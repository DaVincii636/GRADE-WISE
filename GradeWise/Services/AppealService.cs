using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Threading.Tasks;
using System.Web;
using GradeWise.Data;
using GradeWise.Models;
using MongoDB.Bson;
using MongoDB.Driver;
using MongoDB.Driver.GridFS;

namespace GradeWise.Services
{
    /// <summary>
    /// Grade appeals: the student side (send, list, own pictures) and the faculty side (review, approve, reject).
    /// Every rule (deadline, both limits, ownership, picture checks) is enforced here on the
    /// server. The student id always comes from the signed-in account, never from the request.
    /// </summary>
    public static class AppealService
    {
        public const int MaxPendingPerCourse = 3;
        public const int MaxPerAssessment = 3;

        /// <summary>One school week: 5 weekdays (Saturday and Sunday do not count) after the score was posted.</summary>
        public const int DeadlineWeekdays = 5;

        public const int MaxPictures = 10;
        public const int MaxPictureBytes = 5 * 1024 * 1024;
        public const int MaxTitleLength = 100;
        public const int MaxExplanationLength = 1000;

        /// <summary>The instructor's reply: required on rejection, optional on approval.</summary>
        public const int MaxReplyLength = 1000;

        private const long MaxPicturePixels = 50000000;
        private const double SameScoreTolerance = 0.005;

        // One submit at a time per student and course, so two quick clicks cannot slip past a limit.
        private static readonly ConcurrentDictionary<string, object> SubmitLocks = new ConcurrentDictionary<string, object>();

        // ---------- the student's view of one course ----------

        /// <summary>
        /// Builds the picker rows (with the reason a score cannot be picked) and the "My appeals" list.
        /// Only the released terms are shown, the same as the student's score table.
        /// </summary>
        public static AppealPanelViewModel BuildPanel(string studentId, string courseId)
        {
            var panel = NewPanel(courseId);
            if (string.IsNullOrEmpty(studentId) || string.IsNullOrEmpty(courseId)) return panel;

            try
            {
                var db = new MongoDbContext();
                var course = db.Courses.Find(c => c.Id == courseId && c.StudentIds.Contains(studentId)).FirstOrDefault();
                if (course == null) return panel;

                var record = db.Grades.Find(g => g.CourseId == course.Id && g.StudentId == studentId).FirstOrDefault();
                var appeals = db.Appeals.Find(a => a.CourseId == course.Id && a.StudentId == studentId)
                    .SortByDescending(a => a.CreatedAtUtc)
                    .ToList();

                var now = DateTime.UtcNow;
                panel.Available = true;
                panel.CourseId = course.Id;
                panel.PendingCount = appeals.Count(a => a.Status == AppealStatuses.Pending);

                var names = new Dictionary<string, string>();
                foreach (var category in ReleasedCategories(course))
                {
                    var entry = FindEntry(record, category.Name);
                    foreach (var assessment in CourseService.OrderedAssessments(category))
                    {
                        names[assessment.Id] = assessment.Name;

                        var own = FindBox(entry, assessment.Id);
                        var row = new AppealScoreRow
                        {
                            Period = GradePeriods.Normalize(category.Period),
                            Category = category.Name,
                            AssessmentId = assessment.Id,
                            AssessmentName = assessment.Name,
                            MaxScore = assessment.MaxScore,
                            Score = own != null ? own.Score : null
                        };
                        row.State = StateOf(appeals, assessment.Id, own, now);
                        row.Reason = ReasonText(row.State);
                        panel.Rows.Add(row);
                    }
                }

                // Assessments that were removed after an appeal keep their appeal in the list.
                foreach (var category in course.Categories ?? new List<GradeCategory>())
                    foreach (var assessment in CourseService.OrderedAssessments(category))
                        names[assessment.Id] = assessment.Name;

                foreach (var a in appeals)
                {
                    string name;
                    panel.Items.Add(new AppealListItem
                    {
                        Id = a.Id,
                        Title = a.Title,
                        Explanation = a.Explanation,
                        Category = a.Category,
                        AssessmentName = a.AssessmentId != null && names.TryGetValue(a.AssessmentId, out name) ? name : "Removed assessment",
                        RecordedScore = a.RecordedScore,
                        ClaimedScore = a.ClaimedScore,
                        FinalScore = a.FinalScore,
                        Status = a.Status,
                        FacultyReply = a.FacultyReply,
                        CreatedAtUtc = a.CreatedAtUtc,
                        ResolvedAtUtc = a.ResolvedAtUtc,
                        PictureIds = a.PictureIds ?? new List<string>()
                    });
                }
            }
            catch (Exception)
            {
                // A database problem must not break the course page: the appeal feature is just hidden.
                return NewPanel(courseId);
            }

            return panel;
        }

        private static AppealPanelViewModel NewPanel(string courseId)
        {
            return new AppealPanelViewModel
            {
                CourseId = courseId,
                MaxPending = MaxPendingPerCourse,
                MaxPictures = MaxPictures,
                MaxPictureMb = MaxPictureBytes / (1024 * 1024),
                MaxTitleLength = MaxTitleLength,
                MaxExplanationLength = MaxExplanationLength
            };
        }

        // ---------- send an appeal ----------

        /// <summary>
        /// Checks every rule, stores the pictures in GridFS and saves the appeal as Pending.
        /// Nothing is saved when anything is wrong. The instructor is told afterwards; a failed notice or email never undoes the appeal.
        /// </summary>
        public static AppealSubmitResult Submit(string studentId, string courseId, string categoryName, string assessmentId,
            string title, string explanation, string claimedText, IList<HttpPostedFileBase> pictures)
        {
            var result = new AppealSubmitResult();
            if (string.IsNullOrEmpty(studentId) || string.IsNullOrEmpty(courseId))
            {
                result.Errors.Add("That course was not found.");
                return Fail(result);
            }

            var gate = SubmitLocks.GetOrAdd(studentId + "|" + courseId, k => new object());
            lock (gate)
            {
                try
                {
                    return SubmitLocked(result, studentId, courseId, categoryName, assessmentId, title, explanation, claimedText, pictures);
                }
                catch (Exception)
                {
                    result.Ok = false;
                    result.Appeal = null;
                    result.Errors.Clear();
                    result.Errors.Add("Your appeal could not be saved. Please try again.");
                    return Fail(result);
                }
            }
        }

        private static AppealSubmitResult SubmitLocked(AppealSubmitResult result, string studentId, string courseId, string categoryName,
            string assessmentId, string title, string explanation, string claimedText, IList<HttpPostedFileBase> pictures)
        {
            var db = new MongoDbContext();

            // 1. The student must be enrolled in the course (the course id from the page is never trusted on its own).
            var course = db.Courses.Find(c => c.Id == courseId && c.StudentIds.Contains(studentId)).FirstOrDefault();
            if (course == null)
            {
                result.Errors.Add("That course was not found.");
                return Fail(result);
            }

            // 2. The score must exist in a released term of this course.
            GradeCategory category = null;
            GradeAssessment assessment = null;
            foreach (var c in ReleasedCategories(course))
            {
                if (!string.Equals(c.Name, categoryName, StringComparison.OrdinalIgnoreCase)) continue;
                category = c;
                assessment = CourseService.OrderedAssessments(c).FirstOrDefault(a => a.Id == assessmentId);
                break;
            }
            if (category == null || assessment == null)
            {
                result.Errors.Add("That assessment was not found. Please reload the page.");
                return Fail(result);
            }

            var record = db.Grades.Find(g => g.CourseId == course.Id && g.StudentId == studentId).FirstOrDefault();
            var own = FindBox(FindEntry(record, category.Name), assessment.Id);

            // 3. The rules about the score itself (graded, not pending, deadline, both limits).
            var appeals = db.Appeals.Find(a => a.CourseId == course.Id && a.StudentId == studentId).ToList();
            var state = StateOf(appeals, assessment.Id, own, DateTime.UtcNow);
            if (state != AppealScoreStates.Open)
            {
                result.Errors.Add(RefusalText(state));
                return Fail(result);
            }
            var recorded = own.Score.Value;

            // 4. The fields.
            var cleanTitle = (title ?? string.Empty).Trim();
            var cleanText = (explanation ?? string.Empty).Trim();

            if (cleanTitle.Length == 0) result.Errors.Add("Enter a title.");
            else if (cleanTitle.Length > MaxTitleLength) result.Errors.Add("The title must be " + MaxTitleLength + " characters or fewer.");

            if (cleanText.Length == 0) result.Errors.Add("Explain why the score is wrong.");
            else if (cleanText.Length > MaxExplanationLength) result.Errors.Add("The explanation must be " + MaxExplanationLength + " characters or fewer.");

            double claimed;
            if (!TryParseScore(claimedText, out claimed))
            {
                result.Errors.Add("Enter the score you think is correct, as a number.");
            }
            else if (claimed < 0 || claimed > assessment.MaxScore)
            {
                result.Errors.Add("The score you claim must be from 0 to " + Num(assessment.MaxScore) + ".");
            }
            else if (Math.Abs(claimed - recorded) < SameScoreTolerance)
            {
                result.Errors.Add("The score you claim must be different from the recorded score (" + Num(recorded) + ").");
            }

            // 5. The pictures: 1 to 10, JPG or PNG, up to 5 MB each, and the content must really be that image.
            var files = (pictures ?? new List<HttpPostedFileBase>()).Where(f => f != null).ToList();
            var checkedPictures = new List<CheckedPicture>();
            if (files.Count == 0) result.Errors.Add("Attach at least 1 picture as proof.");
            else if (files.Count > MaxPictures) result.Errors.Add("You can attach up to " + MaxPictures + " pictures.");
            else
            {
                for (var i = 0; i < files.Count; i++)
                {
                    CheckedPicture picture;
                    string problem;
                    if (!CheckPicture(files[i], out picture, out problem))
                    {
                        result.Errors.Add("Picture " + (i + 1) + ": " + problem);
                        continue;
                    }
                    checkedPictures.Add(picture);
                }
            }

            if (result.Errors.Count > 0) return Fail(result);

            // 6. Everything is fine: store the pictures, then the appeal. If saving the appeal fails, the pictures are removed again.
            var appealId = "ap-" + Guid.NewGuid().ToString("N").Substring(0, 12);
            var bucket = db.AppealPictures;
            var storedIds = new List<ObjectId>();

            try
            {
                // Several pictures are stored at the same time; one after another is slow on an online database.
                var uploaded = new ObjectId?[checkedPictures.Count];
                try
                {
                    Parallel.For(0, checkedPictures.Count, new ParallelOptions { MaxDegreeOfParallelism = 4 }, i =>
                    {
                        var options = new GridFSUploadOptions
                        {
                            Metadata = new BsonDocument
                            {
                                { "appealId", appealId },
                                { "studentId", studentId },
                                { "courseId", course.Id },
                                { "contentType", checkedPictures[i].ContentType }
                            }
                        };
                        var fileName = "appeal-" + appealId + "-" + (i + 1) + (checkedPictures[i].ContentType == "image/png" ? ".png" : ".jpg");
                        uploaded[i] = bucket.UploadFromBytes(fileName, checkedPictures[i].Bytes, options);
                    });
                }
                finally
                {
                    // keeps the picture order, and lets the catch below remove whatever was stored
                    storedIds.AddRange(uploaded.Where(x => x.HasValue).Select(x => x.Value));
                }

                var appeal = new GradeAppeal
                {
                    Id = appealId,
                    CourseId = course.Id,
                    StudentId = studentId,
                    Category = category.Name,
                    AssessmentId = assessment.Id,
                    Title = cleanTitle,
                    Explanation = cleanText,
                    RecordedScore = recorded,
                    ClaimedScore = claimed,
                    PictureIds = storedIds.Select(x => x.ToString()).ToList(),
                    Status = AppealStatuses.Pending,
                    CreatedAtUtc = DateTime.SpecifyKind(DateTime.UtcNow, DateTimeKind.Utc)
                };
                db.Appeals.InsertOne(appeal);

                result.Ok = true;
                result.Appeal = appeal;
                result.Message = "Your appeal was sent. Your instructor will review it.";
            }
            catch (Exception)
            {
                foreach (var id in storedIds)
                {
                    try { bucket.Delete(id); } catch (Exception) { /* nothing more can be done */ }
                }
                throw;
            }

            // 7. Tell the instructor. Neither a failed notice nor a failed email can undo the saved appeal.
            NotifyInstructor(db, course, studentId, category, assessment, appealId);
            return result;
        }

        private static void NotifyInstructor(MongoDbContext db, Course course, string studentId, GradeCategory category, GradeAssessment assessment, string appealId = null)
        {
            try
            {
                var student = db.Users.Find(u => u.Id == studentId).FirstOrDefault();
                var studentName = student == null || string.IsNullOrWhiteSpace(student.FullName) ? "A student" : student.FullName;
                var faculty = string.IsNullOrEmpty(course.FacultyId) ? null : db.Users.Find(u => u.Id == course.FacultyId).FirstOrDefault();
                if (faculty == null) return;

                try
                {
                    NotificationService.NotifyAppealSubmitted(course, faculty.Id, studentName, category.Name, assessment.Name, appealId);
                }
                catch (Exception) { /* the appeal is saved; the in-app notice is best effort */ }

                EmailService.SendAppealSubmitted(faculty.Email, faculty.FullName, studentName, course.Code, course.Name, category.Name, assessment.Name);
            }
            catch (Exception)
            {
                // intentionally ignored
            }
        }

        // ---------- pictures ----------

        /// <summary>
        /// One picture of the student's own appeal, or null when the appeal is not theirs or the picture does not belong to it.
        /// </summary>
        public static AppealPictureData OpenPicture(string studentId, string appealId, string pictureId)
        {
            if (string.IsNullOrEmpty(studentId) || string.IsNullOrEmpty(appealId) || string.IsNullOrEmpty(pictureId)) return null;

            ObjectId fileId;
            if (!ObjectId.TryParse(pictureId, out fileId)) return null;

            try
            {
                var db = new MongoDbContext();
                var appeal = db.Appeals.Find(a => a.Id == appealId && a.StudentId == studentId).FirstOrDefault();
                if (appeal == null || appeal.PictureIds == null || !appeal.PictureIds.Contains(pictureId)) return null;

                var bytes = db.AppealPictures.DownloadAsBytes(fileId);
                var type = SniffType(bytes);
                return type == null ? null : new AppealPictureData { Bytes = bytes, ContentType = type };
            }
            catch (Exception)
            {
                return null;
            }
        }

        private class CheckedPicture
        {
            public byte[] Bytes;
            public string ContentType;
        }

        private static bool CheckPicture(HttpPostedFileBase file, out CheckedPicture picture, out string problem)
        {
            picture = null;
            problem = null;

            var name = Path.GetFileName(file.FileName ?? string.Empty);
            var extension = (Path.GetExtension(name) ?? string.Empty).ToLowerInvariant();
            if (extension != ".jpg" && extension != ".jpeg" && extension != ".png")
            {
                problem = "only JPG and PNG pictures are allowed.";
                return false;
            }

            if (file.ContentLength <= 0) { problem = "the file is empty."; return false; }
            if (file.ContentLength > MaxPictureBytes)
            {
                problem = "the file is larger than " + (MaxPictureBytes / (1024 * 1024)) + " MB.";
                return false;
            }

            byte[] bytes;
            using (var buffer = new MemoryStream())
            {
                file.InputStream.Position = 0;
                file.InputStream.CopyTo(buffer);
                bytes = buffer.ToArray();
            }
            if (bytes.Length == 0 || bytes.Length > MaxPictureBytes)
            {
                problem = bytes.Length == 0 ? "the file is empty." : "the file is larger than " + (MaxPictureBytes / (1024 * 1024)) + " MB.";
                return false;
            }

            // The content decides, not the name or the type the browser claimed.
            var type = SniffType(bytes);
            if (type == null)
            {
                problem = "this file is not a real JPG or PNG picture.";
                return false;
            }
            var extensionIsPng = extension == ".png";
            if (extensionIsPng != (type == "image/png"))
            {
                problem = "the file does not match its extension.";
                return false;
            }

            try
            {
                using (var stream = new MemoryStream(bytes))
                using (var image = System.Drawing.Image.FromStream(stream, false, true))
                {
                    if ((long)image.Width * image.Height > MaxPicturePixels)
                    {
                        problem = "the picture is too large in pixels.";
                        return false;
                    }
                }
            }
            catch (Exception)
            {
                problem = "this file is not a real JPG or PNG picture.";
                return false;
            }

            picture = new CheckedPicture { Bytes = bytes, ContentType = type };
            return true;
        }

        /// <summary>"image/jpeg" or "image/png" when the first bytes say so, otherwise null.</summary>
        private static string SniffType(byte[] b)
        {
            if (b == null) return null;
            if (b.Length > 3 && b[0] == 0xFF && b[1] == 0xD8 && b[2] == 0xFF) return "image/jpeg";
            if (b.Length > 8 && b[0] == 0x89 && b[1] == 0x50 && b[2] == 0x4E && b[3] == 0x47 && b[4] == 0x0D && b[5] == 0x0A && b[6] == 0x1A && b[7] == 0x0A) return "image/png";
            return null;
        }

        // ---------- the rules about one score ----------

        /// <summary>
        /// Where a score stands for an appeal, checked in this order: not graded, already pending, 3 appeals used,
        /// appeal period ended, 3 pending appeals in the course, otherwise open.
        /// </summary>
        public static string StateOf(IList<GradeAppeal> myAppealsInCourse, string assessmentId, AssessmentScoreEntry own, DateTime nowUtc)
        {
            if (own == null || !own.Score.HasValue) return AppealScoreStates.NotGraded;

            var onThis = myAppealsInCourse.Where(a => a.AssessmentId == assessmentId).ToList();
            if (onThis.Any(a => a.Status == AppealStatuses.Pending)) return AppealScoreStates.Pending;
            if (onThis.Count >= MaxPerAssessment) return AppealScoreStates.Limit;

            // A score saved before appeals existed has no posted date, so its window cannot be told: it is closed.
            if (!own.PostedAtUtc.HasValue || nowUtc >= DeadlineUtc(own.PostedAtUtc.Value)) return AppealScoreStates.Ended;

            if (myAppealsInCourse.Count(a => a.Status == AppealStatuses.Pending) >= MaxPendingPerCourse) return AppealScoreStates.Locked;
            return AppealScoreStates.Open;
        }

        /// <summary>
        /// The moment the appeal window closes: the end of the 5th weekday after the day the score was posted
        /// (server local time; Saturday and Sunday are skipped).
        /// </summary>
        public static DateTime DeadlineUtc(DateTime postedAtUtc)
        {
            var posted = DateTime.SpecifyKind(postedAtUtc, DateTimeKind.Utc).ToLocalTime();
            var day = posted.Date;
            var counted = 0;
            while (counted < DeadlineWeekdays)
            {
                day = day.AddDays(1);
                if (day.DayOfWeek != DayOfWeek.Saturday && day.DayOfWeek != DayOfWeek.Sunday) counted++;
            }
            return DateTime.SpecifyKind(day.AddDays(1), DateTimeKind.Local).ToUniversalTime();
        }

        private static string ReasonText(string state)
        {
            switch (state)
            {
                case AppealScoreStates.Pending: return "Pending";
                case AppealScoreStates.Ended: return "Appeal period ended";
                case AppealScoreStates.Limit: return "3 appeals used";
                case AppealScoreStates.Locked: return "Locked";
                default: return null;
            }
        }

        private static string RefusalText(string state)
        {
            switch (state)
            {
                case AppealScoreStates.NotGraded: return "Only graded scores can be appealed.";
                case AppealScoreStates.Pending: return "You already have a pending appeal for this assessment. Wait for your instructor to decide it.";
                case AppealScoreStates.Limit: return "This assessment already has " + MaxPerAssessment + " appeals, so no more can be sent.";
                case AppealScoreStates.Ended: return "The appeal period for this score has ended. Appeals must be sent within " + DeadlineWeekdays + " weekdays after the score was posted.";
                case AppealScoreStates.Locked: return "You already have " + MaxPendingPerCourse + " pending appeals in this course. Wait for one to be resolved first.";
                default: return "This score cannot be appealed.";
            }
        }


        // =====================================================================
        // Faculty side (Part 2): review, approve, reject.
        // The faculty id always comes from the signed-in account; every call checks that the appeal's course is theirs.
        // =====================================================================

        /// <summary>
        /// The pending appeals of one of the instructor's courses, oldest first, with what the review window shows.
        /// Empty (never null) when the course is not theirs or the database cannot be read.
        /// </summary>
        public static FacultyAppealsViewModel PendingForFaculty(string facultyId, string courseId)
        {
            var model = new FacultyAppealsViewModel { CourseId = courseId, MaxReplyLength = MaxReplyLength };
            if (string.IsNullOrEmpty(facultyId) || string.IsNullOrEmpty(courseId)) return model;

            try
            {
                var db = new MongoDbContext();
                var course = db.Courses.Find(c => c.Id == courseId && c.FacultyId == facultyId).FirstOrDefault();
                if (course == null) return model;

                var appeals = db.Appeals.Find(a => a.CourseId == course.Id && a.Status == AppealStatuses.Pending)
                    .SortBy(a => a.CreatedAtUtc)
                    .ToList();
                if (appeals.Count == 0) return model;

                var studentIds = appeals.Select(a => a.StudentId).Where(id => id != null).Distinct().ToList();
                var users = db.Users.Find(u => studentIds.Contains(u.Id)).ToList()
                    .GroupBy(u => u.Id).ToDictionary(g => g.Key, g => g.First());
                var records = db.Grades.Find(g => g.CourseId == course.Id && studentIds.Contains(g.StudentId)).ToList()
                    .GroupBy(g => g.StudentId).ToDictionary(g => g.Key, g => g.First());

                foreach (var appeal in appeals)
                {
                    User student;
                    GradeRecord record;
                    users.TryGetValue(appeal.StudentId ?? string.Empty, out student);
                    records.TryGetValue(appeal.StudentId ?? string.Empty, out record);
                    model.Pending.Add(BuildReviewItem(course, appeal, student, record));
                }
            }
            catch (Exception)
            {
                // A database problem must not break the class record: the alert buttons are just not shown.
                return new FacultyAppealsViewModel { CourseId = courseId, MaxReplyLength = MaxReplyLength };
            }

            return model;
        }

        /// <summary>
        /// Approves a pending appeal: saves the corrected score through the normal score saving (PS, totals and
        /// history update) and marks the appeal Approved. The student is told afterwards; a failed notice or email
        /// never undoes the decision.
        /// </summary>
        public static AppealDecisionResult Approve(string facultyId, string appealId, string finalScoreText, string replyText)
        {
            var result = new AppealDecisionResult();
            try
            {
                var db = new MongoDbContext();
                Course course;
                var appeal = FindOwnedAppeal(db, facultyId, appealId, out course);
                if (appeal == null) return Refuse(result, "That appeal was not found.");
                result.Appeal = appeal;

                if (appeal.Status != AppealStatuses.Pending) return Refuse(result, "This appeal was already decided.");

                var record = db.Grades.Find(g => g.CourseId == course.Id && g.StudentId == appeal.StudentId).FirstOrDefault();
                var item = BuildReviewItem(course, appeal, null, record);
                if (item.AssessmentRemoved) return Refuse(result, "The assessment was removed from the course, so this appeal can only be rejected.");
                if (item.StudentRemoved) return Refuse(result, "The student is no longer enrolled, so this appeal can only be rejected.");

                double final;
                if (!TryParseScore(finalScoreText, out final)) return Refuse(result, "Enter the correct score as a number.");
                if (final < 0 || final > item.MaxScore + 0.0000001) return Refuse(result, "The correct score must be from 0 to " + Num(item.MaxScore) + ".");
                final = Math.Round(final, 2);

                var reply = (replyText ?? string.Empty).Trim();
                if (reply.Length > MaxReplyLength) return Refuse(result, "The note must be " + MaxReplyLength + " characters or fewer.");

                // Claim the decision first: only one request can move the appeal out of Pending.
                var now = DateTime.SpecifyKind(DateTime.UtcNow, DateTimeKind.Utc);
                var claimed = db.Appeals.UpdateOne(
                    a => a.Id == appeal.Id && a.Status == AppealStatuses.Pending,
                    Builders<GradeAppeal>.Update
                        .Set(a => a.Status, AppealStatuses.Approved)
                        .Set(a => a.FinalScore, (double?)final)
                        .Set(a => a.FacultyReply, reply.Length == 0 ? null : reply)
                        .Set(a => a.ResolvedAtUtc, (DateTime?)now));
                if (claimed.MatchedCount == 0) return Refuse(result, "This appeal was already decided.");

                // Then the score, through the same logic as the class record.
                List<string> errors;
                bool saved;
                try
                {
                    saved = CourseService.SaveSingleScore(course.Id, facultyId, appeal.StudentId, appeal.AssessmentId, final, out errors);
                }
                catch (Exception)
                {
                    saved = false;
                    errors = new List<string>();
                }

                if (!saved)
                {
                    // Put the appeal back so the instructor can try again; the score was not changed.
                    try
                    {
                        db.Appeals.UpdateOne(
                            a => a.Id == appeal.Id && a.Status == AppealStatuses.Approved,
                            Builders<GradeAppeal>.Update
                                .Set(a => a.Status, AppealStatuses.Pending)
                                .Set(a => a.FinalScore, (double?)null)
                                .Set(a => a.FacultyReply, (string)null)
                                .Set(a => a.ResolvedAtUtc, (DateTime?)null));
                    }
                    catch (Exception) { /* nothing more can be done */ }

                    return Refuse(result, errors != null && errors.Count > 0
                        ? "The score could not be saved: " + errors[0]
                        : "The score could not be saved. Please try again.");
                }

                appeal.Status = AppealStatuses.Approved;
                appeal.FinalScore = final;
                appeal.FacultyReply = reply.Length == 0 ? null : reply;
                appeal.ResolvedAtUtc = now;

                TellStudent(db, course, appeal, item, true);

                result.Ok = true;
                result.Message = "Appeal approved. " + (item.StudentName ?? "The student") + "'s " + item.AssessmentName + " score is now " + Num(final) + ".";
                return result;
            }
            catch (Exception)
            {
                return Refuse(result, "The appeal could not be approved. Please try again.");
            }
        }

        /// <summary>Rejects a pending appeal with a reason. The score is not changed.</summary>
        public static AppealDecisionResult Reject(string facultyId, string appealId, string reasonText)
        {
            var result = new AppealDecisionResult();
            try
            {
                var db = new MongoDbContext();
                Course course;
                var appeal = FindOwnedAppeal(db, facultyId, appealId, out course);
                if (appeal == null) return Refuse(result, "That appeal was not found.");
                result.Appeal = appeal;

                if (appeal.Status != AppealStatuses.Pending) return Refuse(result, "This appeal was already decided.");

                var reason = (reasonText ?? string.Empty).Trim();
                if (reason.Length == 0) return Refuse(result, "Enter the reason for rejecting this appeal.");
                if (reason.Length > MaxReplyLength) return Refuse(result, "The reason must be " + MaxReplyLength + " characters or fewer.");

                var now = DateTime.SpecifyKind(DateTime.UtcNow, DateTimeKind.Utc);
                var claimed = db.Appeals.UpdateOne(
                    a => a.Id == appeal.Id && a.Status == AppealStatuses.Pending,
                    Builders<GradeAppeal>.Update
                        .Set(a => a.Status, AppealStatuses.Rejected)
                        .Set(a => a.FacultyReply, reason)
                        .Set(a => a.ResolvedAtUtc, (DateTime?)now));
                if (claimed.MatchedCount == 0) return Refuse(result, "This appeal was already decided.");

                appeal.Status = AppealStatuses.Rejected;
                appeal.FacultyReply = reason;
                appeal.ResolvedAtUtc = now;

                var record = db.Grades.Find(g => g.CourseId == course.Id && g.StudentId == appeal.StudentId).FirstOrDefault();
                var item = BuildReviewItem(course, appeal, null, record);
                TellStudent(db, course, appeal, item, false);

                result.Ok = true;
                result.Message = "Appeal rejected. The score was not changed.";
                return result;
            }
            catch (Exception)
            {
                return Refuse(result, "The appeal could not be rejected. Please try again.");
            }
        }

        /// <summary>
        /// One picture of an appeal in one of the instructor's own courses, or null when the course is not theirs
        /// or the picture does not belong to the appeal.
        /// </summary>
        public static AppealPictureData OpenPictureForFaculty(string facultyId, string appealId, string pictureId)
        {
            if (string.IsNullOrEmpty(facultyId) || string.IsNullOrEmpty(appealId) || string.IsNullOrEmpty(pictureId)) return null;

            ObjectId fileId;
            if (!ObjectId.TryParse(pictureId, out fileId)) return null;

            try
            {
                var db = new MongoDbContext();
                Course course;
                var appeal = FindOwnedAppeal(db, facultyId, appealId, out course);
                if (appeal == null || appeal.PictureIds == null || !appeal.PictureIds.Contains(pictureId)) return null;

                var bytes = db.AppealPictures.DownloadAsBytes(fileId);
                var type = SniffType(bytes);
                return type == null ? null : new AppealPictureData { Bytes = bytes, ContentType = type };
            }
            catch (Exception)
            {
                return null;
            }
        }

        /// <summary>The appeal, only when its course belongs to this instructor.</summary>
        private static GradeAppeal FindOwnedAppeal(MongoDbContext db, string facultyId, string appealId, out Course course)
        {
            course = null;
            if (string.IsNullOrEmpty(facultyId) || string.IsNullOrEmpty(appealId)) return null;

            var appeal = db.Appeals.Find(a => a.Id == appealId).FirstOrDefault();
            if (appeal == null || string.IsNullOrEmpty(appeal.CourseId)) return null;

            var courseId = appeal.CourseId;
            course = db.Courses.Find(c => c.Id == courseId && c.FacultyId == facultyId).FirstOrDefault();
            return course == null ? null : appeal;
        }

        private static AppealReviewItem BuildReviewItem(Course course, GradeAppeal appeal, User student, GradeRecord record)
        {
            GradeCategory category = null;
            GradeAssessment assessment = null;
            foreach (var c in course.Categories ?? new List<GradeCategory>())
            {
                var found = CourseService.OrderedAssessments(c).FirstOrDefault(a => a.Id == appeal.AssessmentId);
                if (found == null) continue;
                category = c;
                assessment = found;
                break;
            }

            var enrolled = course.StudentIds != null && course.StudentIds.Contains(appeal.StudentId);
            var own = category == null ? null : FindBox(FindEntry(record, category.Name), assessment.Id);

            return new AppealReviewItem
            {
                Id = appeal.Id,
                CourseId = course.Id,
                StudentId = appeal.StudentId,
                StudentName = student == null || string.IsNullOrWhiteSpace(student.FullName) ? "Unknown student" : student.FullName,
                StudentNo = student == null ? null : student.StudentNo,
                Category = category != null ? category.Name : appeal.Category,
                AssessmentId = appeal.AssessmentId,
                AssessmentName = assessment != null ? assessment.Name : "Removed assessment",
                MaxScore = assessment != null ? assessment.MaxScore : 0,
                Period = category != null ? GradePeriods.Normalize(category.Period) : null,
                Title = appeal.Title,
                Explanation = appeal.Explanation,
                RecordedScore = appeal.RecordedScore,
                CurrentScore = own != null ? own.Score : null,
                ClaimedScore = appeal.ClaimedScore,
                PictureIds = appeal.PictureIds ?? new List<string>(),
                Status = appeal.Status,
                CreatedAtUtc = appeal.CreatedAtUtc,
                AssessmentRemoved = assessment == null,
                StudentRemoved = !enrolled
            };
        }

        /// <summary>In-app notice and email to the student. Best effort: never undoes the decision.</summary>
        private static void TellStudent(MongoDbContext db, Course course, GradeAppeal appeal, AppealReviewItem item, bool approved)
        {
            try
            {
                // The instructor's "new grade appeal" notice is done now: mark it as read.
                NotificationService.ResolveAppealSubmitted(course, appeal.Id, item.StudentName, item.Category, item.AssessmentName);

                try
                {
                    NotificationService.NotifyAppealDecided(course, appeal.StudentId, item.Category, item.AssessmentName, approved, appeal.FinalScore, appeal.FacultyReply, appeal.Id);
                }
                catch (Exception) { /* the decision is saved; the in-app notice is best effort */ }

                var student = db.Users.Find(u => u.Id == appeal.StudentId).FirstOrDefault();
                if (student == null || string.IsNullOrEmpty(student.Email)) return;

                EmailService.SendAppealDecision(student.Email, student.FullName, course.Code, course.Name, item.Category, item.AssessmentName,
                    approved, appeal.RecordedScore, appeal.FinalScore, appeal.FacultyReply);
            }
            catch (Exception)
            {
                // intentionally ignored
            }
        }

        private static AppealDecisionResult Refuse(AppealDecisionResult result, string message)
        {
            result.Ok = false;
            result.Message = message;
            return result;
        }

        // ---------- helpers ----------

        private static AppealSubmitResult Fail(AppealSubmitResult result)
        {
            result.Ok = false;
            if (string.IsNullOrEmpty(result.Message) && result.Errors.Count > 0) result.Message = result.Errors[0];
            return result;
        }

        /// <summary>The categories of the terms the instructor released (same rule as the student's score table).</summary>
        private static List<GradeCategory> ReleasedCategories(Course course)
        {
            var scope = GradeScopes.Normalize(course.ReflectedScope);
            return (course.Categories ?? new List<GradeCategory>())
                .Where(c => GradeScopes.Includes(scope, c))
                .OrderBy(c => GradePeriods.Normalize(c.Period) == GradePeriods.Midterm ? 0 : 1)
                .ThenBy(c => GradeGroups.Normalize(c.Group) == GradeGroups.Exam ? 1 : 0)
                .ToList();
        }

        private static ScoreEntry FindEntry(GradeRecord record, string categoryName)
        {
            if (record == null || record.Scores == null) return null;
            return record.Scores.FirstOrDefault(s => string.Equals(s.Category, categoryName, StringComparison.OrdinalIgnoreCase));
        }

        private static AssessmentScoreEntry FindBox(ScoreEntry entry, string assessmentId)
        {
            if (entry == null || entry.AssessmentScores == null) return null;
            return entry.AssessmentScores.FirstOrDefault(a => a.AssessmentId == assessmentId);
        }

        private static bool TryParseScore(string text, out double value)
        {
            value = 0;
            if (string.IsNullOrWhiteSpace(text)) return false;
            if (!double.TryParse(text.Trim(), NumberStyles.Float, CultureInfo.InvariantCulture, out value)) return false;
            return !double.IsNaN(value) && !double.IsInfinity(value);
        }

        private static string Num(double value)
        {
            return value.ToString("0.##", CultureInfo.InvariantCulture);
        }
    }
}
