using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Web;
using GradeWise.Data;
using GradeWise.Models;
using MongoDB.Bson;
using MongoDB.Driver;
using MongoDB.Driver.GridFS;

namespace GradeWise.Services
{
    /// <summary>
    /// Grade appeals, student side. Every rule (deadline, both limits, ownership, picture checks) is enforced here on the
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
                for (var i = 0; i < checkedPictures.Count; i++)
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
                    storedIds.Add(bucket.UploadFromBytes(fileName, checkedPictures[i].Bytes, options));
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
            NotifyInstructor(db, course, studentId, category, assessment);
            return result;
        }

        private static void NotifyInstructor(MongoDbContext db, Course course, string studentId, GradeCategory category, GradeAssessment assessment)
        {
            try
            {
                var student = db.Users.Find(u => u.Id == studentId).FirstOrDefault();
                var studentName = student == null || string.IsNullOrWhiteSpace(student.FullName) ? "A student" : student.FullName;
                var faculty = string.IsNullOrEmpty(course.FacultyId) ? null : db.Users.Find(u => u.Id == course.FacultyId).FirstOrDefault();
                if (faculty == null) return;

                var label = category.Name + " / " + assessment.Name;

                try
                {
                    NotificationService.Add(faculty.Id, course.Id, course.Code, NotificationKinds.AppealSubmitted,
                        "Grade appeal in " + course.Code,
                        studentName + " appealed a score: " + label + ".");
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
