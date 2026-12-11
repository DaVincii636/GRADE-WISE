using System;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using System.Security.Cryptography;
using System.Text;
using GradeWise.Data;
using GradeWise.Models;
using MongoDB.Driver;

namespace GradeWise.Services
{
    /// <summary>
    /// Official classes (subject + section + term + professor). A class is a Course document with SectionId,
    /// SubjectId and TermId, so score entry, categories, analytics and appeals work on it like on any course.
    /// Its StudentIds are kept equal to the Registrar's enrollments (SyncRosters).
    /// </summary>
    public static class ClassService
    {
        private static readonly object SyncLock = new object();

        // ---------- Create class ----------

        public static object GetCreateOptions(string facultyId)
        {
            var db = new MongoDbContext();

            var subjects = AuthorizedSubjects(db, facultyId);
            var terms = db.Terms.Find(_ => true).ToList().Where(t => !CourseService.IsCompletedTerm(t)).ToList();
            var termIds = terms.Select(t => t.Id).ToList();
            var sections = db.Sections.Find(Builders<Section>.Filter.In(s => s.TermId, termIds)).ToList();
            var sectionIds = sections.Select(s => s.Id).ToList();

            var classes = db.Courses.Find(Builders<Course>.Filter.In(c => c.SectionId, sectionIds)).ToList();
            var subjectIds = subjects.Select(s => s.Id).ToList();
            var enrollments = db.Enrollments.Find(
                    Builders<Enrollment>.Filter.In(e => e.SectionId, sectionIds)
                    & Builders<Enrollment>.Filter.In(e => e.SubjectId, subjectIds))
                .ToList()
                .Where(IsActive)
                .ToList();

            return new
            {
                terms = terms.Select(t => new { id = t.Id, name = t.Name, isCurrent = t.IsCurrent }),
                programs = db.Programs.Find(_ => true).ToList().OrderBy(p => p.Code)
                    .Select(p => new { code = p.Code, name = p.Name, yearLevels = p.YearLevels }),
                sections = sections.Select(s => new
                {
                    id = s.Id,
                    termId = s.TermId,
                    name = s.Name,
                    programCode = s.ProgramCode,
                    yearLevel = s.YearLevel,
                    capacity = s.Capacity,
                    takenSubjectIds = classes.Where(c => c.SectionId == s.Id && c.TermId == s.TermId).Select(c => c.SubjectId).ToList(),
                    enrolledBySubject = enrollments.Where(e => e.SectionId == s.Id && e.TermId == s.TermId)
                        .GroupBy(e => e.SubjectId)
                        .ToDictionary(g => g.Key, g => g.Select(e => e.StudentId).Distinct().Count())
                }),
                subjects = subjects.Select(s => new { id = s.Id, code = s.Code, title = s.Title, units = s.Units })
            };
        }

        public static object SaveClass(string facultyId, string termId, string programCode, int yearLevel, string sectionId, string subjectId)
        {
            var db = new MongoDbContext();
            var errors = new Dictionary<string, string>();

            var term = string.IsNullOrEmpty(termId) ? null : db.Terms.Find(t => t.Id == termId).FirstOrDefault();
            if (term == null) errors["termId"] = "Choose an academic term.";
            else if (CourseService.IsCompletedTerm(term)) errors["termId"] = "That term has already ended.";

            var section = string.IsNullOrEmpty(sectionId) ? null : db.Sections.Find(s => s.Id == sectionId).FirstOrDefault();
            if (section == null || section.TermId != termId || section.ProgramCode != programCode || section.YearLevel != yearLevel)
                errors["sectionId"] = "Choose a section from the list.";

            var subject = AuthorizedSubjects(db, facultyId).FirstOrDefault(s => s.Id == subjectId);
            if (subject == null) errors["subjectId"] = "You are not authorized to teach that subject.";

            if (errors.Count > 0) return new { ok = false, errors };

            var duplicate = new
            {
                ok = false,
                errors = new Dictionary<string, string> { { "subjectId", section.Name + " already has a " + subject.Code + " class this term." } }
            };
            if (db.Courses.Find(c => c.SectionId == section.Id && c.SubjectId == subject.Id && c.TermId == term.Id).Any()) return duplicate;

            var course = new Course
            {
                // Built from section + subject + term, so two requests at once cannot create the same class twice.
                Id = ClassId(section.Id, subject.Id, term.Id),
                Code = subject.Code,
                Name = subject.Title,
                Section = section.Name,
                Term = term.Name,
                SectionId = section.Id,
                SubjectId = subject.Id,
                TermId = term.Id,
                FacultyId = facultyId,
                Categories = CourseService.DefaultCategories()
            };

            try
            {
                db.Courses.InsertOne(course);
            }
            catch (MongoWriteException ex) when (ex.WriteError.Category == ServerErrorCategory.DuplicateKey)
            {
                return duplicate;
            }

            SyncRosters(db, new List<Course> { course });
            return new { ok = true, classId = course.Id, rosterAdded = course.StudentIds.Count };
        }

        // ---------- My classes ----------

        public static object GetClassList(string facultyId)
        {
            var db = new MongoDbContext();
            var courses = db.Courses.Find(c => c.FacultyId == facultyId).ToList();
            SyncRosters(db, courses);

            var terms = db.Terms.Find(_ => true).ToList();
            var sectionIds = courses.Where(c => c.IsOfficial()).Select(c => c.SectionId).Distinct().ToList();
            var sections = db.Sections.Find(Builders<Section>.Filter.In(s => s.Id, sectionIds)).ToList().ToDictionary(s => s.Id);
            var dropped = db.Enrollments.Find(Builders<Enrollment>.Filter.In(e => e.SectionId, sectionIds)).ToList()
                .Where(e => !IsActive(e))
                .ToList();
            var current = terms.FirstOrDefault(t => t.IsCurrent);

            var classes = courses.Select(c =>
            {
                Section section = null;
                if (c.IsOfficial()) sections.TryGetValue(c.SectionId, out section);
                var term = terms.FirstOrDefault(t => c.IsOfficial()
                    ? t.Id == c.TermId
                    : string.Equals(t.Name, c.Term, StringComparison.OrdinalIgnoreCase));

                return new
                {
                    id = c.Id,
                    termId = term == null ? c.Term : term.Id,
                    termName = term == null ? c.Term : term.Name,
                    subjectCode = c.Code,
                    subjectTitle = c.Name,
                    sectionName = section == null ? c.Section : section.Name,
                    programCode = section == null ? "" : section.ProgramCode,
                    yearLevel = section == null ? 0 : section.YearLevel,
                    enrolled = c.StudentIds.Count,
                    capacity = section == null ? 0 : section.Capacity,
                    dropped = dropped.Count(e => e.SectionId == c.SectionId && e.SubjectId == c.SubjectId && e.TermId == c.TermId),
                    isLegacy = !c.IsOfficial()
                };
            }).ToList();

            return new { classes, currentTermId = current == null ? "" : current.Id };
        }

        // ---------- Roster ----------

        public static object GetRoster(string facultyId, string classId)
        {
            var db = new MongoDbContext();
            var course = string.IsNullOrEmpty(classId) ? null
                : db.Courses.Find(c => c.Id == classId && c.FacultyId == facultyId).FirstOrDefault();
            if (course == null) return new { found = false };

            SyncRosters(db, new List<Course> { course });

            var section = course.IsOfficial() ? db.Sections.Find(s => s.Id == course.SectionId).FirstOrDefault() : null;
            var enrollments = course.IsOfficial() ? EnrollmentsOf(db, course) : new List<Enrollment>();
            var ids = enrollments.Select(e => e.StudentId).Distinct().ToList();
            var users = db.Users.Find(Builders<User>.Filter.In(u => u.Id, ids)).ToList().ToDictionary(u => u.Id);

            var students = enrollments.Where(e => IsActive(e) && users.ContainsKey(e.StudentId) && course.StudentIds.Contains(e.StudentId))
                .GroupBy(e => e.StudentId).Select(g => g.First())
                .OrderBy(e => users[e.StudentId].LastName ?? users[e.StudentId].FullName)
                .Select(e => new
                {
                    studentNo = users[e.StudentId].StudentNo,
                    name = users[e.StudentId].FullName,
                    programCode = section == null ? "" : section.ProgramCode,
                    yearLevel = section == null ? 0 : section.YearLevel,
                    status = "",
                    enrolledAt = Iso(e.EnrolledAt)
                }).ToList();

            var droppedStudents = enrollments.Where(e => !IsActive(e) && users.ContainsKey(e.StudentId) && !course.StudentIds.Contains(e.StudentId))
                .GroupBy(e => e.StudentId).Select(g => g.First())
                .Select(e => new { studentNo = users[e.StudentId].StudentNo, name = users[e.StudentId].FullName, droppedAt = Iso(e.DroppedAt) })
                .ToList();

            return new
            {
                found = true,
                @class = new
                {
                    subjectCode = course.Code,
                    subjectTitle = course.Name,
                    sectionName = section == null ? course.Section : section.Name,
                    termName = course.Term,
                    capacity = section == null ? 0 : section.Capacity,
                    isLegacy = !course.IsOfficial()
                },
                students,
                dropped = droppedStudents
            };
        }

        // ---------- Roster sync ----------

        /// <summary>Brings every official class of one professor up to date with the Registrar's enrollments.</summary>
        public static void SyncFacultyRosters(string facultyId)
        {
            if (string.IsNullOrEmpty(facultyId)) return;
            var db = new MongoDbContext();
            SyncRosters(db, db.Courses.Find(c => c.FacultyId == facultyId).ToList());
        }

        /// <summary>
        /// Makes StudentIds of official classes equal to the active enrollments. Dropped students leave the
        /// class list but their grade records are kept. Older (legacy) courses are never touched.
        /// </summary>
        private static void SyncRosters(MongoDbContext db, List<Course> courses)
        {
            lock (SyncLock)
            {
                foreach (var course in courses.Where(c => c.IsOfficial()))
                {
                    var ids = EnrollmentsOf(db, course).Where(IsActive).Select(e => e.StudentId).Distinct().ToList();
                    var official = db.Users.Find(Builders<User>.Filter.In(u => u.Id, ids)).ToList()
                        .Where(u => u.Role == Roles.Student).Select(u => u.Id).ToList();

                    var courseId = course.Id;
                    var stored = db.Courses.Find(c => c.Id == courseId).FirstOrDefault();
                    if (stored == null) continue;

                    var added = official.Except(stored.StudentIds).ToList();
                    var removed = stored.StudentIds.Except(official).ToList();

                    foreach (var studentId in added) CourseService.EnsureRecord(db, stored, studentId);
                    if (added.Count > 0)
                        db.Courses.UpdateOne(c => c.Id == courseId, Builders<Course>.Update.AddToSetEach(c => c.StudentIds, added));
                    foreach (var studentId in removed)
                    {
                        var gone = studentId;
                        db.Courses.UpdateOne(c => c.Id == courseId, Builders<Course>.Update.Pull(c => c.StudentIds, gone));
                    }
                    foreach (var studentId in added) NotificationService.NotifyEnrolled(stored, studentId);

                    course.StudentIds = official;
                }
            }
        }

        // ---------- helpers ----------

        internal static List<Subject> AuthorizedSubjects(MongoDbContext db, string facultyId)
        {
            var allowed = db.FacultySubjects.Find(f => f.Id == facultyId).FirstOrDefault();
            if (allowed == null || allowed.SubjectIds == null) return new List<Subject>();

            return db.Subjects.Find(Builders<Subject>.Filter.In(s => s.Id, allowed.SubjectIds)).ToList()
                .Where(s => s.IsActive)
                .ToList();
        }

        private static List<Enrollment> EnrollmentsOf(MongoDbContext db, Course course)
        {
            return db.Enrollments.Find(e => e.SectionId == course.SectionId && e.SubjectId == course.SubjectId && e.TermId == course.TermId).ToList();
        }

        private static bool IsActive(Enrollment e)
        {
            return !string.Equals(e.Status, Enrollment.Dropped, StringComparison.OrdinalIgnoreCase);
        }

        private static string Iso(DateTime? date)
        {
            return date.HasValue ? date.Value.ToString("o", CultureInfo.InvariantCulture) : "";
        }

        private static string ClassId(string sectionId, string subjectId, string termId)
        {
            using (var sha = SHA1.Create())
            {
                var hash = sha.ComputeHash(Encoding.UTF8.GetBytes(sectionId + "|" + subjectId + "|" + termId));
                return "c-" + BitConverter.ToString(hash, 0, 8).Replace("-", "").ToLowerInvariant();
            }
        }
    }
}
