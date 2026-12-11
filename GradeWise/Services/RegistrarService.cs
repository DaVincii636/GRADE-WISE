using System;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using System.Text.RegularExpressions;
using GradeWise.Data;
using GradeWise.Models;
using MongoDB.Driver;
using Newtonsoft.Json;

namespace GradeWise.Services
{
    /// <summary>
    /// The Registrar's data logic behind the Admin pages Programs, Students, Subjects, Faculty, Sections and Enrollment.
    /// AdminController only calls these methods and returns the answer as JSON; every rule is checked here, on the server,
    /// so nothing depends on the browser. Answers follow the shape the page scripts (Scripts/admin-*.js) read:
    /// { ok, message, errors } for saves, and named lists (programs, subjects, sections ...) for reads.
    /// </summary>
    public static class RegistrarService
    {
        private static readonly object WriteLock = new object();
        private static readonly Regex CodePattern = new Regex(@"^[A-Za-z0-9-]{2,12}$");
        private static readonly Regex SectionNamePattern = new Regex(@"^[A-Za-z0-9-]{1,20}$");

        // ================================================================
        // Small helpers
        // ================================================================
        private static bool Same(string a, string b)
        {
            return string.Equals((a ?? string.Empty).Trim(), (b ?? string.Empty).Trim(), StringComparison.OrdinalIgnoreCase);
        }

        private static bool IsActiveEnrollment(Enrollment e)
        {
            return !Same(e.Status, Enrollment.Dropped);
        }

        private static bool IsOpen(AcademicTerm term)
        {
            return term != null && !CourseService.IsCompletedTerm(term);
        }

        private static string NewId(string prefix)
        {
            return prefix + "-" + Guid.NewGuid().ToString("N").Substring(0, 8);
        }

        private static string Iso(DateTime? date)
        {
            return date.HasValue ? date.Value.ToString("o", CultureInfo.InvariantCulture) : string.Empty;
        }

        private static string Plural(int n, string one, string many)
        {
            return n == 1 ? one : many;
        }

        private static object Done(string message)
        {
            return new { ok = true, message };
        }

        private static object Refuse(string message)
        {
            return new { ok = false, message, errors = new Dictionary<string, string>() };
        }

        private static object Refuse(string field, string message)
        {
            return new { ok = false, message, errors = new Dictionary<string, string> { { field, message } } };
        }

        private static object Refuse(string message, Dictionary<string, string> errors)
        {
            return new { ok = false, message, errors };
        }

        private static string NameOf(User u)
        {
            if (u == null) return string.Empty;
            return !string.IsNullOrWhiteSpace(u.FullName) ? u.FullName : (u.Email ?? u.StudentNo ?? string.Empty);
        }

        private static string Squash(string text)
        {
            return Regex.Replace((text ?? string.Empty).Trim(), @"\s+", " ");
        }

        private static bool ParseBool(string text, bool fallback)
        {
            bool value;
            return bool.TryParse((text ?? string.Empty).Trim(), out value) ? value : fallback;
        }

        private static AcademicTerm CurrentTerm(MongoDbContext db)
        {
            return db.Terms.Find(t => t.IsCurrent).FirstOrDefault();
        }

        private static string ClassKey(string sectionId, string subjectId)
        {
            return sectionId + "|" + subjectId;
        }

        // ================================================================
        // Academic terms (read only here; the Academic terms page manages them)
        // ================================================================
        public static object TermList()
        {
            var db = new MongoDbContext();
            var terms = db.Terms.Find(_ => true).ToList()
                .OrderByDescending(t => t.IsCurrent)
                .ThenByDescending(t => t.StartDate ?? DateTime.MinValue)
                .ThenBy(t => t.Name)
                .Select(t => new { id = t.Id, name = t.Name, isCurrent = t.IsCurrent, isOpen = IsOpen(t) })
                .ToList();
            return new { terms };
        }

        // ================================================================
        // Programs
        // ================================================================
        public static object ProgramList()
        {
            SyncQuietly();
            var db = new MongoDbContext();
            var programs = db.Programs.Find(_ => true).ToList();
            var students = db.Users.Find(u => u.Role == Roles.Student).ToList();
            var sections = db.Sections.Find(_ => true).ToList();

            var list = programs.OrderBy(p => p.Code).Select(p =>
            {
                var theirStudents = students.Where(s => Same(s.ProgramCode, p.Code)).ToList();
                var theirSections = sections.Where(s => Same(s.ProgramCode, p.Code)).ToList();
                var maxYear = Math.Max(
                    theirStudents.Select(s => s.YearLevel ?? 0).DefaultIfEmpty(0).Max(),
                    theirSections.Select(s => s.YearLevel).DefaultIfEmpty(0).Max());
                return new
                {
                    id = p.Id,
                    code = p.Code,
                    name = p.Name,
                    yearLevels = p.YearLevels,
                    isActive = p.IsActive,
                    studentCount = theirStudents.Count,
                    sectionCount = theirSections.Count,
                    maxYearLevelInUse = maxYear
                };
            }).ToList();

            return new { programs = list };
        }

        public static object SaveProgram(string id, string code, string name, string yearLevels, string isActive)
        {
            var db = new MongoDbContext();
            var errors = new Dictionary<string, string>();

            code = (code ?? string.Empty).Trim().ToUpperInvariant();
            name = Squash(name);
            int years;
            var active = ParseBool(isActive, true);

            if (code.Length == 0) errors["code"] = "Program code is required.";
            else if (!CodePattern.IsMatch(code)) errors["code"] = "Program code must be 2 to 12 letters, numbers or dashes.";

            if (name.Length == 0) errors["name"] = "Program name is required.";
            else if (name.Length > 120) errors["name"] = "Program name must be 120 characters or fewer.";

            if (!int.TryParse((yearLevels ?? string.Empty).Trim(), NumberStyles.None, CultureInfo.InvariantCulture, out years))
                errors["yearLevels"] = "Number of year levels is required.";
            else if (years < 1 || years > 6) errors["yearLevels"] = "Choose 1 to 6 year levels.";

            if (errors.Count > 0) return Refuse("Please fix the highlighted fields.", errors);

            lock (WriteLock)
            {
                var all = db.Programs.Find(_ => true).ToList();
                var editing = string.IsNullOrEmpty(id) ? null : all.FirstOrDefault(p => p.Id == id);
                if (!string.IsNullOrEmpty(id) && editing == null) return Refuse("id", "That program no longer exists.");

                if (all.Any(p => Same(p.Code, code) && (editing == null || p.Id != editing.Id)))
                    return Refuse("code", "A program with the code " + code + " already exists.");

                if (editing == null)
                {
                    db.Programs.InsertOne(new AcademicProgram { Id = NewId("p"), Code = code, Name = name, YearLevels = years, IsActive = active });
                    return Done(code + " was added.");
                }

                var students = db.Users.Find(u => u.Role == Roles.Student).ToList().Where(s => Same(s.ProgramCode, editing.Code)).ToList();
                var sections = db.Sections.Find(_ => true).ToList().Where(s => Same(s.ProgramCode, editing.Code)).ToList();

                if (!Same(editing.Code, code) && (students.Count > 0 || sections.Count > 0))
                    return Refuse("code", "The code cannot change: " + students.Count + " " + Plural(students.Count, "student", "students") +
                        " and " + sections.Count + " " + Plural(sections.Count, "section", "sections") + " use it.");

                var maxYear = Math.Max(
                    students.Select(s => s.YearLevel ?? 0).DefaultIfEmpty(0).Max(),
                    sections.Select(s => s.YearLevel).DefaultIfEmpty(0).Max());
                if (years < maxYear)
                    return Refuse("yearLevels", "At least " + maxYear + " year levels are needed: students or sections of " + editing.Code + " are in year " + maxYear + ".");

                db.Programs.UpdateOne(p => p.Id == editing.Id, Builders<AcademicProgram>.Update
                    .Set(p => p.Code, code).Set(p => p.Name, name).Set(p => p.YearLevels, years).Set(p => p.IsActive, active));
                return Done(code + " was saved.");
            }
        }

        // ================================================================
        // Subjects
        // ================================================================
        public static object SubjectList()
        {
            SyncQuietly();
            var db = new MongoDbContext();
            var subjects = db.Subjects.Find(_ => true).ToList();
            var faculty = db.FacultySubjects.Find(_ => true).ToList();
            var current = CurrentTerm(db);
            var courses = db.Courses.Find(c => c.SubjectId != null)
                .Project<Course>(Builders<Course>.Projection.Include(c => c.SubjectId).Include(c => c.TermId).Include(c => c.Term)).ToList();

            var list = subjects.OrderBy(s => s.Code).Select(s => new
            {
                id = s.Id,
                code = s.Code,
                title = s.Title,
                units = s.Units,
                isActive = s.IsActive,
                authorizedFacultyCount = faculty.Count(f => f.SubjectIds != null && f.SubjectIds.Contains(s.Id)),
                classCountThisTerm = current == null ? 0 : courses.Count(c => c.SubjectId == s.Id && InTerm(c, current)),
                classCount = courses.Count(c => c.SubjectId == s.Id)
            }).ToList();

            return new { subjects = list };
        }

        public static object SaveSubject(string id, string code, string title, string units, string isActive)
        {
            var db = new MongoDbContext();
            var errors = new Dictionary<string, string>();

            code = (code ?? string.Empty).Trim().ToUpperInvariant();
            title = Squash(title);
            var active = ParseBool(isActive, true);
            double unitValue;

            if (code.Length == 0) errors["code"] = "Subject code is required.";
            else if (!CodePattern.IsMatch(code)) errors["code"] = "Subject code must be 2 to 12 letters, numbers or dashes.";

            if (title.Length == 0) errors["title"] = "Subject title is required.";
            else if (title.Length > 150) errors["title"] = "Subject title must be 150 characters or fewer.";

            if (string.IsNullOrWhiteSpace(units)) errors["units"] = "Units are required.";
            else if (!double.TryParse(units.Trim(), NumberStyles.Float, CultureInfo.InvariantCulture, out unitValue)
                     || unitValue < 0.5 || unitValue > 10 || Math.Abs(unitValue * 2 - Math.Round(unitValue * 2)) > 1e-9)
                errors["units"] = "Units must be between 0.5 and 10, in steps of 0.5.";

            if (errors.Count > 0) return Refuse("Please fix the highlighted fields.", errors);
            unitValue = double.Parse(units.Trim(), CultureInfo.InvariantCulture);

            lock (WriteLock)
            {
                var all = db.Subjects.Find(_ => true).ToList();
                var editing = string.IsNullOrEmpty(id) ? null : all.FirstOrDefault(s => s.Id == id);
                if (!string.IsNullOrEmpty(id) && editing == null) return Refuse("id", "That subject no longer exists.");

                if (all.Any(s => Same(s.Code, code) && (editing == null || s.Id != editing.Id)))
                    return Refuse("code", "A subject with the code " + code + " already exists.");

                if (editing == null)
                {
                    db.Subjects.InsertOne(new Subject { Id = NewId("sub"), Code = code, Title = title, Units = unitValue, IsActive = active });
                    return Done(code + " was added.");
                }

                var classCount = (int)db.Courses.CountDocuments(c => c.SubjectId == editing.Id);
                if (!Same(editing.Code, code) && classCount > 0)
                    return Refuse("code", "The code cannot change: " + classCount + " " + Plural(classCount, "class uses", "classes use") + " it.");

                db.Subjects.UpdateOne(s => s.Id == editing.Id, Builders<Subject>.Update
                    .Set(s => s.Code, code).Set(s => s.Title, title).Set(s => s.Units, unitValue).Set(s => s.IsActive, active));
                return Done(code + " was saved.");
            }
        }

        /// <summary>Turns one subject on (offered) or off (not offered). Existing classes, grades and faculty authorizations stay as they are.</summary>
        public static object SetSubjectOffered(string id, string isActive)
        {
            var db = new MongoDbContext();
            var active = ParseBool(isActive, true);

            lock (WriteLock)
            {
                var subject = string.IsNullOrEmpty(id) ? null : db.Subjects.Find(s => s.Id == id).FirstOrDefault();
                if (subject == null) return Refuse("id", "That subject no longer exists.");

                db.Subjects.UpdateOne(s => s.Id == subject.Id, Builders<Subject>.Update.Set(s => s.IsActive, active));
                return Done(subject.Code + (active
                    ? " is now offered."
                    : " is no longer offered. Its existing classes and grades stay."));
            }
        }

        // ================================================================
        // Courses <-> Subjects: a course (class) and a subject are the same thing.
        // Every course a faculty member already has is listed in the subject catalogue, linked to it
        // (Course.SubjectId), and its subject is authorized for that faculty member. Only courses that are
        // not linked yet are touched, so unticking a subject on the Faculty page is never undone by a later sync.
        // ================================================================
        private const double DefaultUnits = 3;
        private static readonly Regex InvalidCodeChars = new Regex(@"[^A-Za-z0-9-]");

        /// <summary>A course code as a subject code: spaces become dashes, other symbols are dropped, up to 12 characters, upper case. Empty when nothing usable is left.</summary>
        public static string SubjectCodeOf(string courseCode)
        {
            var code = Regex.Replace((courseCode ?? string.Empty).Trim(), @"\s+", "-");
            code = InvalidCodeChars.Replace(code, string.Empty);
            if (code.Length > 12) code = code.Substring(0, 12);
            code = code.ToUpperInvariant();
            return code.Length < 2 ? string.Empty : code;
        }

        private static bool InTerm(Course c, AcademicTerm term)
        {
            if (term == null) return false;
            return (!string.IsNullOrEmpty(c.TermId) && c.TermId == term.Id) || Same(c.Term, term.Name);
        }

        private static readonly object SyncGate = new object();
        private static DateTime _lastSync = DateTime.MinValue;

        /// <summary>Brings every Admin page in step with the data already in the database. Runs at most every few seconds; never throws.</summary>
        private static void SyncQuietly()
        {
            try
            {
                lock (SyncGate)
                {
                    if ((DateTime.UtcNow - _lastSync).TotalSeconds < 5) return;
                    SyncRegistrarData();
                    _lastSync = DateTime.UtcNow;
                }
            }
            catch (Exception) { /* the pages still list what is saved; the next load tries again */ }
        }

        /// <summary>
        /// Fills the Registrar's collections from data that already exists, in this order: subjects and faculty authorizations
        /// (from courses), programs (from students), sections (from courses), enrollments and student terms (from the students
        /// on each course) and blank Program / Year Level of students (from their section). It only ADDS: nothing is changed,
        /// overwritten or deleted, and a record the Registrar dropped or removed is not brought back.
        /// </summary>
        public static void SyncRegistrarData()
        {
            SyncCoursesToSubjects();
            var db = new MongoDbContext();
            lock (WriteLock)
            {
                SyncProgramsFromStudents(db);
                SyncSectionsFromCourses(db);
                SyncEnrollmentsFromCourses(db);
            }
        }

        private static void SyncProgramsFromStudents(MongoDbContext db)
        {
            var students = db.Users.Find(u => u.Role == Roles.Student).ToList();
            var programs = db.Programs.Find(_ => true).ToList();
            foreach (var group in students.Where(s => !string.IsNullOrWhiteSpace(s.ProgramCode)).GroupBy(s => s.ProgramCode.Trim().ToUpperInvariant()))
            {
                var code = group.Key;
                if (!CodePattern.IsMatch(code) || programs.Any(p => Same(p.Code, code))) continue;
                var maxYear = group.Select(s => s.YearLevel ?? 0).DefaultIfEmpty(0).Max();
                var program = new AcademicProgram { Id = NewId("p"), Code = code, Name = code, YearLevels = Math.Min(6, Math.Max(4, maxYear)), IsActive = true };
                db.Programs.InsertOne(program);
                programs.Add(program);
            }
        }

        // "BSIT-3D" -> program letters "BSIT", year 3, tail "3D"
        private static readonly Regex SectionParts = new Regex(@"^([A-Z]+)-?(\d)([A-Z0-9]*)$");

        private static string SectionNameOf(string raw)
        {
            var name = Regex.Replace((raw ?? string.Empty).Trim().ToUpperInvariant().Replace(' ', '-'), "[^A-Z0-9-]", string.Empty);
            return name.Length > 20 ? name.Substring(0, 20) : name;
        }

        private static string SortedLetters(string text)
        {
            return new string(text.ToUpperInvariant().OrderBy(ch => ch).ToArray());
        }

        private static AcademicTerm TermOfCourse(List<AcademicTerm> terms, Course c)
        {
            return terms.FirstOrDefault(t => !string.IsNullOrEmpty(c.TermId) && t.Id == c.TermId)
                ?? terms.FirstOrDefault(t => Same(t.Name, c.Term));
        }

        /// <summary>
        /// The official section a course's section name stands for in a term: the one with that name, or the one of the same
        /// program, year and section letter (older courses wrote it differently, e.g. SBIT-3D for BSIT-3D). Null when none exists
        /// (and none is made unless create is true).
        /// </summary>
        private static Section ResolveSection(MongoDbContext db, List<Section> sections, List<AcademicProgram> programs, AcademicTerm term, string rawName, bool create, int studentCount)
        {
            var name = SectionNameOf(rawName);
            if (name.Length == 0 || term == null) return null;

            var inTerm = sections.Where(s => s.TermId == term.Id).ToList();
            var exact = inTerm.FirstOrDefault(s => Same(s.Name, name));
            if (exact != null) return exact;

            var parts = SectionParts.Match(name);
            if (!parts.Success) return null;
            var letters = parts.Groups[1].Value;
            int year = int.Parse(parts.Groups[2].Value);
            var tail = parts.Groups[2].Value + parts.Groups[3].Value;

            var program = programs.FirstOrDefault(p => Same(p.Code, letters))
                ?? programs.FirstOrDefault(p => SortedLetters(p.Code) == SortedLetters(letters));
            if (program == null || year < 1 || year > program.YearLevels) return null;

            var sameSpot = inTerm.Where(s =>
            {
                var other = SectionParts.Match(SectionNameOf(s.Name));
                return Same(s.ProgramCode, program.Code) && s.YearLevel == year && other.Success && (other.Groups[2].Value + other.Groups[3].Value) == tail;
            }).ToList();
            if (sameSpot.Count == 1) return sameSpot[0];
            if (sameSpot.Count > 1 || !create) return null;

            var made = new Section { Id = NewId("s"), TermId = term.Id, Name = name, ProgramCode = program.Code, YearLevel = year, Capacity = Math.Min(500, Math.Max(50, studentCount)) };
            db.Sections.InsertOne(made);
            sections.Add(made);
            return made;
        }

        /// <summary>The courses an older faculty member created by hand (no official section yet) that name a section.</summary>
        private static List<Course> NamedSectionCourses(MongoDbContext db)
        {
            return db.Courses.Find(c => c.Section != null && c.Section != "")
                .Project<Course>(Builders<Course>.Projection.Include(c => c.Section).Include(c => c.Term).Include(c => c.TermId)
                    .Include(c => c.SectionId).Include(c => c.SubjectId).Include(c => c.StudentIds))
                .ToList().Where(c => string.IsNullOrEmpty(c.SectionId)).ToList();
        }

        private static void SyncSectionsFromCourses(MongoDbContext db)
        {
            var courses = NamedSectionCourses(db);
            if (courses.Count == 0) return;
            var terms = db.Terms.Find(_ => true).ToList();
            var sections = db.Sections.Find(_ => true).ToList();
            var programs = db.Programs.Find(_ => true).ToList();

            foreach (var group in courses.GroupBy(c => (TermOfCourse(terms, c) == null ? string.Empty : TermOfCourse(terms, c).Id) + "|" + SectionNameOf(c.Section)))
            {
                var first = group.First();
                var term = TermOfCourse(terms, first);
                var students = group.SelectMany(c => c.StudentIds ?? new List<string>()).Distinct().Count();
                ResolveSection(db, sections, programs, term, first.Section, true, students);
            }
        }

        private static void SyncEnrollmentsFromCourses(MongoDbContext db)
        {
            var courses = NamedSectionCourses(db)
                .Where(c => !string.IsNullOrEmpty(c.SubjectId) && c.StudentIds != null && c.StudentIds.Count > 0).ToList();
            if (courses.Count == 0) return;

            var terms = db.Terms.Find(_ => true).ToList();
            var sections = db.Sections.Find(_ => true).ToList();
            var programs = db.Programs.Find(_ => true).ToList();
            var students = db.Users.Find(u => u.Role == Roles.Student).ToList().ToDictionary(u => u.Id);
            var existing = db.Enrollments.Find(_ => true).ToList();
            // any record (even a dropped one) means the Registrar already decided: never add it again
            var seen = new HashSet<string>(existing.Select(e => e.StudentId + "|" + e.TermId + "|" + e.SubjectId));

            var fresh = new List<Enrollment>();
            foreach (var course in courses)
            {
                var term = TermOfCourse(terms, course);
                var section = ResolveSection(db, sections, programs, term, course.Section, false, 0);
                if (section == null) continue;

                foreach (var studentId in course.StudentIds.Distinct())
                {
                    if (!students.ContainsKey(studentId)) continue;
                    if (!seen.Add(studentId + "|" + term.Id + "|" + course.SubjectId)) continue;
                    fresh.Add(new Enrollment
                    {
                        Id = NewId("e"),
                        StudentId = studentId,
                        TermId = term.Id,
                        SectionId = section.Id,
                        SubjectId = course.SubjectId,
                        Status = "Enrolled",
                        EnrolledAt = DateTime.UtcNow
                    });
                }
            }
            if (fresh.Count == 0) return;
            db.Enrollments.InsertMany(fresh);

            var active = existing.Concat(fresh).Where(IsActiveEnrollment).ToList();
            var sectionById = sections.ToDictionary(s => s.Id);

            // blank Program / Year Level: take them from the section the student is in, when every section agrees
            foreach (var studentId in fresh.Select(e => e.StudentId).Distinct())
            {
                var user = students[studentId];
                if (!string.IsNullOrWhiteSpace(user.ProgramCode) && user.YearLevel.HasValue) continue;
                var spots = active.Where(e => e.StudentId == studentId && sectionById.ContainsKey(e.SectionId))
                    .Select(e => sectionById[e.SectionId]).Select(s => s.ProgramCode.ToUpperInvariant() + "|" + s.YearLevel).Distinct().ToList();
                if (spots.Count != 1) continue;
                var section = active.Where(e => e.StudentId == studentId && sectionById.ContainsKey(e.SectionId)).Select(e => sectionById[e.SectionId]).First();
                if (string.IsNullOrWhiteSpace(user.ProgramCode)) { user.ProgramCode = section.ProgramCode; db.Users.UpdateOne(u => u.Id == studentId, Builders<User>.Update.Set(u => u.ProgramCode, section.ProgramCode)); }
                if (!user.YearLevel.HasValue) { user.YearLevel = section.YearLevel; db.Users.UpdateOne(u => u.Id == studentId, Builders<User>.Update.Set(u => u.YearLevel, (int?)section.YearLevel)); }
            }

            // each student needs a status for the term before the Enrollment page can change their records
            var haveStatus = new HashSet<string>(db.StudentTerms.Find(_ => true).Project(t => t.Id).ToList());
            foreach (var group in fresh.GroupBy(e => new { e.StudentId, e.TermId }))
            {
                var key = StudentTerm.KeyOf(group.Key.StudentId, group.Key.TermId);
                if (haveStatus.Contains(key)) continue;
                var user = students[group.Key.StudentId];
                var ids = active.Where(e => e.StudentId == group.Key.StudentId && e.TermId == group.Key.TermId).Select(e => e.SectionId).Distinct().ToList();
                Section only = ids.Count == 1 && sectionById.ContainsKey(ids[0]) ? sectionById[ids[0]] : null;
                var regular = only != null && Same(user.ProgramCode, only.ProgramCode) && user.YearLevel == only.YearLevel;
                db.StudentTerms.InsertOne(new StudentTerm
                {
                    Id = key,
                    StudentId = group.Key.StudentId,
                    TermId = group.Key.TermId,
                    Status = regular ? StudentTerm.Regular : StudentTerm.Irregular,
                    SectionId = regular ? only.Id : null
                });
            }
        }

        /// <summary>Links every course that has no subject yet to a subject of the same code (adding the subject when it is missing) and authorizes it for the course's faculty. Returns how many courses were linked.</summary>
        public static int SyncCoursesToSubjects()
        {
            var db = new MongoDbContext();
            lock (WriteLock)
            {
                var unlinked = db.Courses.Find(c => c.SubjectId == null || c.SubjectId == "")
                    .Project<Course>(Builders<Course>.Projection.Include(c => c.Code).Include(c => c.Name).Include(c => c.FacultyId))
                    .ToList();
                if (unlinked.Count == 0) return 0;

                var subjects = db.Subjects.Find(_ => true).ToList();
                var linked = 0;
                foreach (var course in unlinked) if (LinkCourse(db, course, subjects)) linked++;
                return linked;
            }
        }

        /// <summary>Called after a faculty member creates or edits a course: keeps its subject and authorization in step with its code.</summary>
        public static void EnsureCourseSubject(string courseId)
        {
            if (string.IsNullOrEmpty(courseId)) return;
            var db = new MongoDbContext();
            lock (WriteLock)
            {
                var course = db.Courses.Find(c => c.Id == courseId).FirstOrDefault();
                if (course == null) return;

                var code = SubjectCodeOf(course.Code);
                if (code.Length == 0) return;

                if (!string.IsNullOrEmpty(course.SubjectId))
                {
                    var current = db.Subjects.Find(s => s.Id == course.SubjectId).FirstOrDefault();
                    if (current != null && Same(current.Code, code)) return;
                }
                LinkCourse(db, course, db.Subjects.Find(_ => true).ToList());
            }
        }

        /// <summary>Why a new class cannot be made for this course code (its subject is not offered); null when it can.</summary>
        public static string NotOfferedMessage(string courseCode)
        {
            var code = SubjectCodeOf(courseCode);
            if (code.Length == 0) return null;
            var db = new MongoDbContext();
            var subject = db.Subjects.Find(_ => true).ToList().FirstOrDefault(s => Same(s.Code, code));
            return subject != null && !subject.IsActive ? subject.Code + " is not offered, so new classes cannot be created for it." : null;
        }

        private static bool LinkCourse(MongoDbContext db, Course course, List<Subject> subjects)
        {
            var code = SubjectCodeOf(course.Code);
            if (code.Length == 0) return false;

            var subject = subjects.FirstOrDefault(s => Same(s.Code, code));
            if (subject == null)
            {
                var title = Squash(course.Name);
                if (title.Length == 0) title = code;
                if (title.Length > 150) title = title.Substring(0, 150);
                subject = new Subject { Id = NewId("sub"), Code = code, Title = title, Units = DefaultUnits, IsActive = true };
                db.Subjects.InsertOne(subject);
                subjects.Add(subject);
            }

            db.Courses.UpdateOne(c => c.Id == course.Id, Builders<Course>.Update.Set(c => c.SubjectId, subject.Id));
            if (!string.IsNullOrEmpty(course.FacultyId))
            {
                db.FacultySubjects.UpdateOne(f => f.Id == course.FacultyId,
                    Builders<FacultySubjects>.Update.AddToSet(f => f.SubjectIds, subject.Id),
                    new UpdateOptions { IsUpsert = true });
            }
            return true;
        }

        // ================================================================
        // Faculty: which subjects each faculty member may teach
        // ================================================================
        public static object FacultyList()
        {
            SyncQuietly();
            var db = new MongoDbContext();
            var faculty = db.Users.Find(u => u.Role == Roles.Faculty).ToList();
            var allowed = db.FacultySubjects.Find(_ => true).ToList().ToDictionary(f => f.Id);
            var subjects = db.Subjects.Find(_ => true).ToList().ToDictionary(s => s.Id);
            var current = CurrentTerm(db);
            var courses = current == null ? new List<Course>() : db.Courses.Find(_ => true)
                .Project<Course>(Builders<Course>.Projection.Include(c => c.FacultyId).Include(c => c.TermId).Include(c => c.Term)).ToList()
                .Where(c => InTerm(c, current)).ToList();

            var list = faculty.OrderBy(u => NameOf(u)).Select(u =>
            {
                FacultySubjects own;
                allowed.TryGetValue(u.Id, out own);
                var ids = own == null || own.SubjectIds == null ? new List<string>() : own.SubjectIds;
                return new
                {
                    id = u.Id,
                    name = NameOf(u),
                    email = u.Email,
                    isActive = u.IsActive,
                    subjects = ids.Where(subjects.ContainsKey).Select(i => subjects[i]).OrderBy(s => s.Code)
                        .Select(s => new { id = s.Id, code = s.Code, title = s.Title }).ToList(),
                    classCountThisTerm = courses.Count(c => c.FacultyId == u.Id)
                };
            }).ToList();

            return new { faculty = list };
        }

        public static object SetFacultySubjects(string facultyId, string subjectIdsJson)
        {
            var db = new MongoDbContext();
            var member = string.IsNullOrEmpty(facultyId) ? null : db.Users.Find(u => u.Id == facultyId && u.Role == Roles.Faculty).FirstOrDefault();
            if (member == null) return Refuse("facultyId", "That faculty member no longer exists.");

            List<string> wanted;
            try { wanted = JsonConvert.DeserializeObject<List<string>>(string.IsNullOrWhiteSpace(subjectIdsJson) ? "[]" : subjectIdsJson) ?? new List<string>(); }
            catch (JsonException) { return Refuse("subjectIds", "The subject list was not understood."); }
            wanted = wanted.Where(s => !string.IsNullOrWhiteSpace(s)).Distinct().ToList();

            lock (WriteLock)
            {
                var before = db.FacultySubjects.Find(f => f.Id == member.Id).FirstOrDefault();
                var beforeIds = before == null || before.SubjectIds == null ? new List<string>() : before.SubjectIds;

                var known = db.Subjects.Find(Builders<Subject>.Filter.In(s => s.Id, wanted)).ToList();
                if (known.Count != wanted.Count) return Refuse("subjectIds", "One of the chosen subjects no longer exists.");
                var notOffered = known.FirstOrDefault(s => !s.IsActive && !beforeIds.Contains(s.Id));
                if (notOffered != null) return Refuse("subjectIds", notOffered.Code + " is not offered, so it cannot be newly authorized.");

                db.FacultySubjects.ReplaceOne(f => f.Id == member.Id,
                    new FacultySubjects { Id = member.Id, SubjectIds = wanted },
                    new ReplaceOptions { IsUpsert = true });

                // Removing a subject stops new classes only: classes already created stay as they are.
                var removed = beforeIds.Except(wanted).ToList();
                var still = new List<object>();
                if (removed.Count > 0)
                {
                    var terms = db.Terms.Find(_ => true).ToList().ToDictionary(t => t.Id);
                    var subjects = db.Subjects.Find(_ => true).ToList().ToDictionary(s => s.Id);
                    var courses = db.Courses.Find(c => c.FacultyId == member.Id && c.SubjectId != null)
                        .Project<Course>(Builders<Course>.Projection.Include(c => c.SubjectId).Include(c => c.TermId).Include(c => c.Section).Include(c => c.Code).Include(c => c.Term).Include(c => c.FacultyId))
                        .ToList().Where(c => removed.Contains(c.SubjectId)).ToList();
                    foreach (var c in courses)
                    {
                        AcademicTerm term;
                        terms.TryGetValue(c.TermId ?? string.Empty, out term);
                        if (term == null) term = terms.Values.FirstOrDefault(t => Same(t.Name, c.Term));
                        if (term != null && CourseService.IsCompletedTerm(term)) continue;
                        Subject subject;
                        subjects.TryGetValue(c.SubjectId, out subject);
                        still.Add(new { subjectCode = subject == null ? c.Code : subject.Code, sectionName = c.Section, termName = term == null ? string.Empty : term.Name });
                    }
                }

                return new { ok = true, message = "Subjects for " + NameOf(member) + " were saved.", stillTeaching = still };
            }
        }

        // ================================================================
        // Students: Program and Year Level
        // ================================================================
        private static object StudentRow(User u)
        {
            return new
            {
                id = u.Id,
                studentNo = u.StudentNo,
                fullName = u.FullName,
                firstName = u.FirstName,
                middleName = u.MiddleName,
                lastName = u.LastName,
                suffix = u.Suffix,
                email = u.Email,
                isActive = u.IsActive,
                programCode = u.ProgramCode ?? string.Empty,
                yearLevel = u.YearLevel ?? 0
            };
        }

        public static object StudentList()
        {
            SyncQuietly();
            var db = new MongoDbContext();
            var students = db.Users.Find(u => u.Role == Roles.Student).ToList();
            return new { students = students.Select(StudentRow).ToList() };
        }

        public static object StudentOptions()
        {
            var db = new MongoDbContext();
            var programs = db.Programs.Find(_ => true).ToList().Where(p => p.IsActive).OrderBy(p => p.Code)
                .Select(p => new { code = p.Code, name = p.Name, yearLevels = p.YearLevels }).ToList();
            return new { programs };
        }

        /// <summary>Why a student's Program / Year Level cannot change now (null when it can): they follow a section as a Regular student.</summary>
        private static string RegularConflict(MongoDbContext db, User student, string programCode, int yearLevel)
        {
            var mine = db.StudentTerms.Find(t => t.StudentId == student.Id).ToList().Where(t => Same(t.Status, StudentTerm.Regular) && !string.IsNullOrEmpty(t.SectionId)).ToList();
            if (mine.Count == 0) return null;
            var sectionIds = mine.Select(t => t.SectionId).ToList();
            var sections = db.Sections.Find(Builders<Section>.Filter.In(s => s.Id, sectionIds)).ToList();
            var terms = db.Terms.Find(_ => true).ToList().ToDictionary(t => t.Id);
            foreach (var s in sections)
            {
                AcademicTerm term;
                if (!terms.TryGetValue(s.TermId ?? string.Empty, out term) || !IsOpen(term)) continue;
                if (!Same(s.ProgramCode, programCode) || s.YearLevel != yearLevel)
                    return student.StudentNo + " is Regular in section " + s.Name + " (" + s.ProgramCode + ", year " + s.YearLevel + ") for " + term.Name +
                           ". Set the student Irregular on Enrollment before changing Program or Year Level.";
            }
            return null;
        }

        public static object SaveStudentProfile(string id, string program, string yearLevel)
        {
            var db = new MongoDbContext();
            var student = string.IsNullOrEmpty(id) ? null : db.Users.Find(u => u.Id == id && u.Role == Roles.Student).FirstOrDefault();
            if (student == null) return Refuse("id", "That student no longer exists.");

            var errors = new Dictionary<string, string>();
            program = (program ?? string.Empty).Trim();
            int year;

            var chosen = string.IsNullOrEmpty(program) ? null : db.Programs.Find(_ => true).ToList().FirstOrDefault(p => Same(p.Code, program));
            if (program.Length == 0) errors["program"] = "Program is required.";
            else if (chosen == null) errors["program"] = "Program does not match the available programs.";
            else if (!chosen.IsActive && !Same(student.ProgramCode, chosen.Code)) errors["program"] = chosen.Code + " is not offered, so it cannot be newly chosen.";

            if (!int.TryParse((yearLevel ?? string.Empty).Trim(), NumberStyles.None, CultureInfo.InvariantCulture, out year)) errors["yearLevel"] = "Year Level is required.";
            else if (chosen != null && (year < 1 || year > chosen.YearLevels)) errors["yearLevel"] = "Year Level must be between 1 and " + chosen.YearLevels + " for " + chosen.Code + ".";

            if (errors.Count > 0) return Refuse("Please fix the highlighted fields.", errors);

            var conflict = RegularConflict(db, student, chosen.Code, year);
            if (conflict != null) return Refuse("id", conflict);

            db.Users.UpdateOne(u => u.Id == student.Id, Builders<User>.Update.Set(u => u.ProgramCode, chosen.Code).Set(u => u.YearLevel, (int?)year));
            return Done("Program and Year Level saved for " + student.StudentNo + ".");
        }

        public class ProfileRow
        {
            public int Row { get; set; }
            public string StudentNo { get; set; }
            public string Program { get; set; }
            public int YearLevel { get; set; }
        }

        /// <summary>The CSV update: all or nothing. Every row is checked again here; one bad row means nothing is saved.</summary>
        public static object UpdateStudentProfiles(string rowsJson)
        {
            List<ProfileRow> rows;
            try { rows = JsonConvert.DeserializeObject<List<ProfileRow>>(rowsJson ?? string.Empty); }
            catch (JsonException) { return Refuse("Nothing was updated. The file's rows were not understood."); }
            if (rows == null || rows.Count == 0) return Refuse("Nothing was updated. There are no rows to update.");
            if (rows.Count > 5000) return Refuse("Nothing was updated. A file can update at most 5,000 students at a time.");

            var db = new MongoDbContext();
            var students = db.Users.Find(u => u.Role == Roles.Student).ToList();
            var byNumber = new Dictionary<string, User>(StringComparer.OrdinalIgnoreCase);
            foreach (var s in students) if (!string.IsNullOrEmpty(s.StudentNo)) byNumber[s.StudentNo] = s;
            var programs = db.Programs.Find(_ => true).ToList();

            var bad = new List<object>();
            var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            var plan = new List<Tuple<User, string, int>>();
            var unchanged = 0;

            foreach (var r in rows)
            {
                var errs = new Dictionary<string, string>();
                var no = (r.StudentNo ?? string.Empty).Trim();
                User student;
                if (no.Length == 0 || !byNumber.TryGetValue(no, out student)) { student = null; errs["studentNo"] = "No student account has this Student No."; }
                else if (!seen.Add(no)) errs["studentNo"] = "This Student No. appears more than once in the file.";

                var p = programs.FirstOrDefault(x => Same(x.Code, r.Program));
                if (p == null) errs["program"] = "Program does not match the available programs.";
                else if (!p.IsActive && (student == null || !Same(student.ProgramCode, p.Code))) errs["program"] = p.Code + " is not offered, so it cannot be newly chosen.";

                if (r.YearLevel < 1) errs["yearLevel"] = "Year Level is required.";
                else if (p != null && r.YearLevel > p.YearLevels) errs["yearLevel"] = "Year Level must be between 1 and " + p.YearLevels + " for " + p.Code + ".";

                if (errs.Count == 0)
                {
                    var conflict = RegularConflict(db, student, p.Code, r.YearLevel);
                    if (conflict != null) errs["program"] = conflict;
                }

                if (errs.Count > 0) { bad.Add(new { row = r.Row, errors = errs }); continue; }

                if (Same(student.ProgramCode, p.Code) && (student.YearLevel ?? 0) == r.YearLevel) unchanged++;
                else plan.Add(Tuple.Create(student, p.Code, r.YearLevel));
            }

            if (bad.Count > 0)
                return new { ok = false, message = "Nothing was updated. " + bad.Count + " " + Plural(bad.Count, "row has", "rows have") + " a problem.", rows = bad };

            foreach (var item in plan)
            {
                var id = item.Item1.Id;
                db.Users.UpdateOne(u => u.Id == id, Builders<User>.Update.Set(u => u.ProgramCode, item.Item2).Set(u => u.YearLevel, (int?)item.Item3));
            }

            return new
            {
                ok = true,
                updated = plan.Count,
                unchanged,
                message = plan.Count + " " + Plural(plan.Count, "student was", "students were") + " updated."
            };
        }

        // ================================================================
        // Sections
        // ================================================================
        private class SectionStat
        {
            public int Regular, Enrolled, Rows, Classes, Largest;
            public string LargestCode = string.Empty;
            public Dictionary<string, int> BySubject = new Dictionary<string, int>();
        }

        private static Dictionary<string, SectionStat> StatsFor(MongoDbContext db, List<Section> sections)
        {
            var ids = sections.Select(s => s.Id).ToList();
            var result = ids.ToDictionary(i => i, i => new SectionStat());
            if (ids.Count == 0) return result;

            var subjects = db.Subjects.Find(_ => true).ToList().ToDictionary(s => s.Id);
            var enrollments = db.Enrollments.Find(Builders<Enrollment>.Filter.In(e => e.SectionId, ids)).ToList();
            var regulars = db.StudentTerms.Find(Builders<StudentTerm>.Filter.In(t => t.SectionId, ids)).ToList().Where(t => Same(t.Status, StudentTerm.Regular));
            var classes = db.Courses.Find(Builders<Course>.Filter.In(c => c.SectionId, ids))
                .Project<Course>(Builders<Course>.Projection.Include(c => c.SectionId)).ToList();

            foreach (var t in regulars) { SectionStat s; if (result.TryGetValue(t.SectionId, out s)) s.Regular++; }
            foreach (var c in classes) { SectionStat s; if (result.TryGetValue(c.SectionId, out s)) s.Classes++; }
            foreach (var group in enrollments.GroupBy(e => e.SectionId))
            {
                var stat = result[group.Key];
                stat.Rows = group.Count();
                var active = group.Where(IsActiveEnrollment).ToList();
                stat.Enrolled = active.Count;
                foreach (var perSubject in active.GroupBy(e => e.SubjectId))
                {
                    var count = perSubject.Select(e => e.StudentId).Distinct().Count();
                    stat.BySubject[perSubject.Key] = count;
                    if (count > stat.Largest)
                    {
                        stat.Largest = count;
                        Subject subject;
                        stat.LargestCode = subjects.TryGetValue(perSubject.Key, out subject) ? subject.Code : string.Empty;
                    }
                }
            }
            return result;
        }

        public static object SectionList(string termId)
        {
            SyncQuietly();
            var db = new MongoDbContext();
            if (string.IsNullOrEmpty(termId)) return new { sections = new object[0] };

            var sections = db.Sections.Find(s => s.TermId == termId).ToList();
            var stats = StatsFor(db, sections);
            var list = sections.OrderBy(s => s.ProgramCode).ThenBy(s => s.YearLevel).ThenBy(s => s.Name).Select(s =>
            {
                var st = stats[s.Id];
                return new
                {
                    id = s.Id,
                    termId = s.TermId,
                    name = s.Name,
                    programCode = s.ProgramCode,
                    yearLevel = s.YearLevel,
                    capacity = s.Capacity,
                    regularCount = st.Regular,
                    enrolledCount = st.Enrolled,
                    enrollmentCount = st.Rows,
                    classCount = st.Classes,
                    largestSubject = st.Largest,
                    largestSubjectCode = st.LargestCode
                };
            }).ToList();
            return new { sections = list };
        }

        private static Dictionary<string, Course> ClassesOf(MongoDbContext db, IEnumerable<string> sectionIds, string termId)
        {
            var ids = sectionIds.ToList();
            var result = new Dictionary<string, Course>();
            if (ids.Count == 0) return result;
            var courses = db.Courses.Find(Builders<Course>.Filter.In(c => c.SectionId, ids) & Builders<Course>.Filter.Eq(c => c.TermId, termId))
                .Project<Course>(Builders<Course>.Projection.Include(c => c.SectionId).Include(c => c.SubjectId).Include(c => c.TermId).Include(c => c.FacultyId).Include(c => c.Code)).ToList();
            foreach (var c in courses) result[ClassKey(c.SectionId, c.SubjectId)] = c;
            return result;
        }

        private static Dictionary<string, User> UsersById(MongoDbContext db, IEnumerable<string> ids)
        {
            var list = ids.Where(i => !string.IsNullOrEmpty(i)).Distinct().ToList();
            if (list.Count == 0) return new Dictionary<string, User>();
            return db.Users.Find(Builders<User>.Filter.In(u => u.Id, list)).ToList().ToDictionary(u => u.Id);
        }

        private static object ClassInfo(Course course, Dictionary<string, User> users)
        {
            if (course == null) return null;
            User faculty;
            users.TryGetValue(course.FacultyId ?? string.Empty, out faculty);
            return new { id = course.Id, faculty = new { id = course.FacultyId, name = NameOf(faculty) } };
        }

        public static object SectionDetail(string sectionId)
        {
            var db = new MongoDbContext();
            var section = string.IsNullOrEmpty(sectionId) ? null : db.Sections.Find(s => s.Id == sectionId).FirstOrDefault();
            if (section == null) return null;

            var enrollments = db.Enrollments.Find(e => e.SectionId == section.Id && e.TermId == section.TermId).ToList().Where(IsActiveEnrollment).ToList();
            var classes = ClassesOf(db, new[] { section.Id }, section.TermId);
            var users = UsersById(db, classes.Values.Select(c => c.FacultyId));

            var subjectIds = new HashSet<string>(enrollments.Select(e => e.SubjectId));
            foreach (var c in classes.Values) subjectIds.Add(c.SubjectId);
            var subjects = db.Subjects.Find(_ => true).ToList().Where(s => s.IsActive || subjectIds.Contains(s.Id)).ToList();

            var list = subjects.OrderBy(s => s.Code).Select(s =>
            {
                var enrolled = enrollments.Where(e => e.SubjectId == s.Id).Select(e => e.StudentId).Distinct().Count();
                Course course;
                classes.TryGetValue(ClassKey(section.Id, s.Id), out course);
                return new
                {
                    id = s.Id,
                    code = s.Code,
                    title = s.Title,
                    enrolled,
                    seatsLeft = Math.Max(0, section.Capacity - enrolled),
                    @class = ClassInfo(course, users)
                };
            }).ToList();

            return new { subjects = list };
        }

        public static object SaveSection(string id, string termId, string name, string programCode, string yearLevel, string capacity)
        {
            var db = new MongoDbContext();
            var term = string.IsNullOrEmpty(termId) ? null : db.Terms.Find(t => t.Id == termId).FirstOrDefault();
            if (term == null) return Refuse("termId", "Choose an academic term.");
            if (!IsOpen(term)) return Refuse("termId", term.Name + " has ended, so its sections cannot be changed.");

            name = (name ?? string.Empty).Trim().ToUpperInvariant();
            programCode = (programCode ?? string.Empty).Trim();
            int year, seats;
            var errors = new Dictionary<string, string>();

            lock (WriteLock)
            {
                var editing = string.IsNullOrEmpty(id) ? null : db.Sections.Find(s => s.Id == id).FirstOrDefault();
                if (!string.IsNullOrEmpty(id) && (editing == null || editing.TermId != term.Id)) return Refuse("id", "That section no longer exists.");

                SectionStat stat = editing == null ? new SectionStat() : StatsFor(db, new List<Section> { editing })[editing.Id];
                var placeLocked = editing != null && (stat.Classes > 0 || stat.Rows > 0 || stat.Regular > 0);

                var program = db.Programs.Find(_ => true).ToList().FirstOrDefault(p => Same(p.Code, programCode));
                int.TryParse((yearLevel ?? string.Empty).Trim(), NumberStyles.None, CultureInfo.InvariantCulture, out year);

                if (programCode.Length == 0) errors["programCode"] = "Program is required.";
                else if (placeLocked && !Same(editing.ProgramCode, programCode)) errors["programCode"] = "The program cannot change: classes, enrollments or Regular students use this section.";
                else if (program == null) errors["programCode"] = "Choose a program from the list.";
                else if (!placeLocked && !program.IsActive && !(editing != null && Same(editing.ProgramCode, programCode))) errors["programCode"] = "Choose a program that is offered.";

                if (!errors.ContainsKey("programCode"))
                {
                    if (placeLocked) year = editing.YearLevel;
                    if (year < 1) errors["yearLevel"] = "Year Level is required.";
                    else if (program != null && year > program.YearLevels) errors["yearLevel"] = "Year Level must be between 1 and " + program.YearLevels + " for " + program.Code + ".";
                    else if (placeLocked && year != editing.YearLevel) errors["yearLevel"] = "The year level cannot change: classes, enrollments or Regular students use this section.";
                }

                if (name.Length == 0) errors["name"] = "Section name is required.";
                else if (!SectionNamePattern.IsMatch(name)) errors["name"] = "Section name must be up to 20 letters, numbers or dashes.";
                else if (db.Sections.Find(s => s.TermId == term.Id).ToList().Any(s => Same(s.ProgramCode, programCode) && Same(s.Name, name) && (editing == null || s.Id != editing.Id)))
                    errors["name"] = "A section named " + name + " already exists for " + programCode + " in this term.";

                if (!int.TryParse((capacity ?? string.Empty).Trim(), NumberStyles.None, CultureInfo.InvariantCulture, out seats)) errors["capacity"] = "Capacity is required.";
                else if (seats < 1 || seats > 500) errors["capacity"] = "Capacity must be between 1 and 500.";
                else if (editing != null && stat.Largest > seats)
                    errors["capacity"] = "Capacity cannot be lower than " + stat.Largest + ": " + stat.Largest + " " + Plural(stat.Largest, "student is", "students are") + " enrolled in " + (string.IsNullOrEmpty(stat.LargestCode) ? "one subject" : stat.LargestCode) + " in this section.";
                else if (editing != null && stat.Regular > seats)
                    errors["capacity"] = "Capacity cannot be lower than " + stat.Regular + ": " + stat.Regular + " Regular " + Plural(stat.Regular, "student follows", "students follow") + " this section.";

                if (errors.Count > 0) return Refuse("Please fix the highlighted fields.", errors);

                var canonicalProgram = program != null ? program.Code : programCode;
                if (editing == null)
                {
                    db.Sections.InsertOne(new Section { Id = NewId("s"), TermId = term.Id, Name = name, ProgramCode = canonicalProgram, YearLevel = year, Capacity = seats });
                    return Done(name + " was added.");
                }

                db.Sections.UpdateOne(s => s.Id == editing.Id, Builders<Section>.Update
                    .Set(s => s.Name, name).Set(s => s.ProgramCode, canonicalProgram).Set(s => s.YearLevel, year).Set(s => s.Capacity, seats));

                // Classes keep a copy of the section's name; keep it in step.
                if (!string.Equals(editing.Name, name, StringComparison.Ordinal))
                    db.Courses.UpdateMany(c => c.SectionId == editing.Id, Builders<Course>.Update.Set(c => c.Section, name));

                return Done(name + " was saved.");
            }
        }

        public static object DeleteSection(string id)
        {
            var db = new MongoDbContext();
            lock (WriteLock)
            {
                var section = string.IsNullOrEmpty(id) ? null : db.Sections.Find(s => s.Id == id).FirstOrDefault();
                if (section == null) return Refuse("id", "That section no longer exists.");

                var term = db.Terms.Find(t => t.Id == section.TermId).FirstOrDefault();
                if (term != null && !IsOpen(term)) return Refuse("termId", term.Name + " has ended, so its sections cannot be changed.");

                var stat = StatsFor(db, new List<Section> { section })[section.Id];
                if (stat.Classes > 0 || stat.Rows > 0 || stat.Regular > 0)
                    return Refuse("id", section.Name + " has classes, enrollments or Regular students, so it cannot be deleted.");

                db.Sections.DeleteOne(s => s.Id == section.Id);
                return Done(section.Name + " was deleted.");
            }
        }

        // ================================================================
        // Enrollment
        // ================================================================
        private static object EnrollmentStudent(User u)
        {
            return new
            {
                id = u.Id,
                studentNo = u.StudentNo,
                name = NameOf(u),
                fullName = NameOf(u),
                programCode = u.ProgramCode ?? string.Empty,
                yearLevel = u.YearLevel ?? 0
            };
        }

        public static object TermStudents(string termId, string q)
        {
            SyncQuietly();
            var db = new MongoDbContext();
            q = (q ?? string.Empty).Trim();
            if (string.IsNullOrEmpty(termId)) return new { students = new object[0] };

            // An empty search lists the students (first 200), so the Enrollment page can show them as a clickable list.
            var matches = db.Users.Find(u => u.Role == Roles.Student && u.IsActive).ToList()
                .Where(u => q.Length == 0
                         || (u.StudentNo ?? string.Empty).IndexOf(q, StringComparison.OrdinalIgnoreCase) >= 0
                         || (u.FullName ?? string.Empty).IndexOf(q, StringComparison.OrdinalIgnoreCase) >= 0
                         || (u.LastName ?? string.Empty).IndexOf(q, StringComparison.OrdinalIgnoreCase) >= 0
                         || (u.FirstName ?? string.Empty).IndexOf(q, StringComparison.OrdinalIgnoreCase) >= 0)
                .OrderBy(u => u.StudentNo).Take(200).ToList();

            var ids = matches.Select(u => u.Id).ToList();
            var terms = db.StudentTerms.Find(Builders<StudentTerm>.Filter.In(t => t.StudentId, ids) & Builders<StudentTerm>.Filter.Eq(t => t.TermId, termId)).ToList().ToDictionary(t => t.StudentId);
            var sections = db.Sections.Find(s => s.TermId == termId).ToList().ToDictionary(s => s.Id);
            var enrolled = db.Enrollments.Find(Builders<Enrollment>.Filter.In(e => e.StudentId, ids) & Builders<Enrollment>.Filter.Eq(e => e.TermId, termId)).ToList().Where(IsActiveEnrollment).ToList();

            var list = matches.Select(u =>
            {
                StudentTerm st;
                terms.TryGetValue(u.Id, out st);
                Section section = null;
                if (st != null && !string.IsNullOrEmpty(st.SectionId)) sections.TryGetValue(st.SectionId, out section);
                return new
                {
                    id = u.Id,
                    studentNo = u.StudentNo,
                    name = NameOf(u),
                    programCode = u.ProgramCode ?? string.Empty,
                    yearLevel = u.YearLevel ?? 0,
                    status = st == null ? string.Empty : st.Status,
                    sectionId = st == null ? string.Empty : (st.SectionId ?? string.Empty),
                    sectionName = section == null ? string.Empty : section.Name,
                    enrolledCount = enrolled.Count(e => e.StudentId == u.Id)
                };
            }).ToList();

            return new { students = list };
        }

        private static List<object> EnrollmentRows(MongoDbContext db, List<Enrollment> rows, string termId)
        {
            var subjects = db.Subjects.Find(_ => true).ToList().ToDictionary(s => s.Id);
            var sections = db.Sections.Find(s => s.TermId == termId).ToList().ToDictionary(s => s.Id);
            var classes = ClassesOf(db, rows.Select(r => r.SectionId).Distinct(), termId);
            var users = UsersById(db, classes.Values.Select(c => c.FacultyId));

            return rows.Select(e =>
            {
                Subject subject;
                subjects.TryGetValue(e.SubjectId ?? string.Empty, out subject);
                Section section;
                sections.TryGetValue(e.SectionId ?? string.Empty, out section);
                Course course;
                classes.TryGetValue(ClassKey(e.SectionId, e.SubjectId), out course);
                User faculty = null;
                if (course != null) users.TryGetValue(course.FacultyId ?? string.Empty, out faculty);
                return (object)new
                {
                    id = e.Id,
                    subjectId = e.SubjectId,
                    subjectCode = subject == null ? string.Empty : subject.Code,
                    subjectTitle = subject == null ? string.Empty : subject.Title,
                    units = subject == null ? 0 : subject.Units,
                    sectionId = e.SectionId,
                    sectionName = section == null ? string.Empty : section.Name,
                    classId = course == null ? string.Empty : course.Id,
                    facultyName = NameOf(faculty),
                    status = IsActiveEnrollment(e) ? "Enrolled" : Enrollment.Dropped,
                    enrolledAt = Iso(e.EnrolledAt),
                    droppedAt = Iso(e.DroppedAt),
                    dropReason = e.DropReason ?? string.Empty
                };
            }).ToList();
        }

        /// <summary>One student's status and enrollment records for a term. Null when the student or term does not exist.</summary>
        public static object StudentEnrollments(string studentId, string termId)
        {
            SyncQuietly();
            var db = new MongoDbContext();
            var student = string.IsNullOrEmpty(studentId) ? null : db.Users.Find(u => u.Id == studentId && u.Role == Roles.Student).FirstOrDefault();
            var term = string.IsNullOrEmpty(termId) ? null : db.Terms.Find(t => t.Id == termId).FirstOrDefault();
            if (student == null || term == null) return null;

            var st = db.StudentTerms.Find(Builders<StudentTerm>.Filter.Eq(t => t.Id, StudentTerm.KeyOf(student.Id, term.Id))).FirstOrDefault();
            Section section = null;
            if (st != null && !string.IsNullOrEmpty(st.SectionId)) section = db.Sections.Find(s => s.Id == st.SectionId).FirstOrDefault();

            var rows = db.Enrollments.Find(e => e.StudentId == student.Id && e.TermId == term.Id).ToList();
            return new
            {
                student = EnrollmentStudent(student),
                studentTerm = st == null ? null : new { status = st.Status, sectionId = st.SectionId ?? string.Empty, sectionName = section == null ? string.Empty : section.Name },
                enrollments = EnrollmentRows(db, rows, term.Id)
            };
        }

        public static object SubjectOptions(string studentId, string termId)
        {
            var db = new MongoDbContext();
            var rows = db.Enrollments.Find(e => e.StudentId == studentId && e.TermId == termId).ToList().Where(IsActiveEnrollment).ToList();
            var asRows = EnrollmentRows(db, rows, termId);
            var bySubject = new Dictionary<string, object>();
            for (var i = 0; i < rows.Count; i++) bySubject[rows[i].SubjectId] = asRows[i];

            var subjects = db.Subjects.Find(s => s.IsActive).ToList().OrderBy(s => s.Code).Select(s =>
            {
                object enrolled;
                bySubject.TryGetValue(s.Id, out enrolled);
                return new { id = s.Id, code = s.Code, title = s.Title, units = s.Units, enrolled };
            }).ToList();
            return new { subjects };
        }

        public static object SectionOptions(string studentId, string termId, string subjectId)
        {
            var db = new MongoDbContext();
            var term = string.IsNullOrEmpty(termId) ? null : db.Terms.Find(t => t.Id == termId).FirstOrDefault();
            if (term == null || string.IsNullOrEmpty(subjectId)) return new { sections = new object[0] };

            var st = db.StudentTerms.Find(Builders<StudentTerm>.Filter.Eq(t => t.Id, StudentTerm.KeyOf(studentId, termId))).FirstOrDefault();
            var sections = db.Sections.Find(s => s.TermId == term.Id).ToList();
            if (st != null && Same(st.Status, StudentTerm.Regular)) sections = sections.Where(s => s.Id == st.SectionId).ToList();

            var enrolled = db.Enrollments.Find(e => e.TermId == term.Id && e.SubjectId == subjectId).ToList().Where(IsActiveEnrollment).ToList();
            var classes = ClassesOf(db, sections.Select(s => s.Id), term.Id);
            var users = UsersById(db, classes.Values.Select(c => c.FacultyId));
            var open = IsOpen(term);

            var list = sections.OrderBy(s => s.ProgramCode).ThenBy(s => s.YearLevel).ThenBy(s => s.Name).Select(s =>
            {
                var taken = enrolled.Where(e => e.SectionId == s.Id).Select(e => e.StudentId).Distinct().Count();
                var left = Math.Max(0, s.Capacity - taken);
                Course course;
                classes.TryGetValue(ClassKey(s.Id, subjectId), out course);
                return new
                {
                    id = s.Id,
                    name = s.Name,
                    programCode = s.ProgramCode,
                    yearLevel = s.YearLevel,
                    capacity = s.Capacity,
                    seatsLeft = left,
                    @class = ClassInfo(course, users),
                    available = open && left > 0,
                    reason = !open ? "term closed" : left > 0 ? string.Empty : "full"
                };
            }).ToList();

            return new { sections = list };
        }

        public static object SetStudentStatus(string studentId, string termId, string status, string sectionId)
        {
            var db = new MongoDbContext();
            var term = string.IsNullOrEmpty(termId) ? null : db.Terms.Find(t => t.Id == termId).FirstOrDefault();
            if (term == null) return Refuse("termId", "Choose an academic term.");
            if (!IsOpen(term)) return Refuse("termId", "Enrollment for " + term.Name + " is closed.");

            var student = string.IsNullOrEmpty(studentId) ? null : db.Users.Find(u => u.Id == studentId && u.Role == Roles.Student).FirstOrDefault();
            if (student == null) return Refuse("studentId", "That student no longer exists.");

            status = (status ?? string.Empty).Trim();
            if (!Same(status, StudentTerm.Regular) && !Same(status, StudentTerm.Irregular)) return Refuse("status", "Choose Regular or Irregular.");
            var regular = Same(status, StudentTerm.Regular);

            lock (WriteLock)
            {
                string chosenSectionId = null;
                string where = string.Empty;
                if (regular)
                {
                    if (string.IsNullOrEmpty(student.ProgramCode) || !student.YearLevel.HasValue)
                        return Refuse("sectionId", "Set the program and year level of " + student.StudentNo + " on the Students page first.");

                    var section = string.IsNullOrEmpty(sectionId) ? null : db.Sections.Find(s => s.Id == sectionId && s.TermId == term.Id).FirstOrDefault();
                    if (section == null) return Refuse("sectionId", "Choose the section " + student.StudentNo + " follows this term.");
                    if (!Same(section.ProgramCode, student.ProgramCode) || section.YearLevel != student.YearLevel.Value)
                        return Refuse("sectionId", "Section " + section.Name + " is for " + section.ProgramCode + " year " + section.YearLevel + ", but " + student.StudentNo + " is " + student.ProgramCode + " year " + student.YearLevel.Value + ".");

                    var outside = db.Enrollments.Find(e => e.StudentId == student.Id && e.TermId == term.Id).ToList()
                        .Where(IsActiveEnrollment).FirstOrDefault(e => e.SectionId != section.Id);
                    if (outside != null)
                    {
                        var subject = db.Subjects.Find(s => s.Id == outside.SubjectId).FirstOrDefault();
                        var other = db.Sections.Find(s => s.Id == outside.SectionId).FirstOrDefault();
                        return Refuse("sectionId", student.StudentNo + " is enrolled in " + (subject == null ? "a subject" : subject.Code) + " in " + (other == null ? "another section" : other.Name) + ". Drop it or keep the student Irregular.");
                    }

                    var followers = db.StudentTerms.Find(t => t.SectionId == section.Id && t.TermId == term.Id).ToList()
                        .Count(t => Same(t.Status, StudentTerm.Regular) && t.StudentId != student.Id);
                    if (followers >= section.Capacity)
                        return Refuse("sectionId", "Section " + section.Name + " already has " + followers + " Regular " + Plural(followers, "student", "students") + " (its capacity).");

                    chosenSectionId = section.Id;
                    where = " in " + section.Name;
                }

                db.StudentTerms.ReplaceOne(Builders<StudentTerm>.Filter.Eq(t => t.Id, StudentTerm.KeyOf(student.Id, term.Id)),
                    new StudentTerm
                    {
                        Id = StudentTerm.KeyOf(student.Id, term.Id),
                        StudentId = student.Id,
                        TermId = term.Id,
                        Status = regular ? StudentTerm.Regular : StudentTerm.Irregular,
                        SectionId = chosenSectionId
                    },
                    new ReplaceOptions { IsUpsert = true });

                return Done(student.StudentNo + " is " + (regular ? StudentTerm.Regular : StudentTerm.Irregular) + where + " for " + term.Name + ".");
            }
        }

        public static object Enroll(string studentId, string termId, string subjectId, string sectionId)
        {
            var db = new MongoDbContext();
            var term = string.IsNullOrEmpty(termId) ? null : db.Terms.Find(t => t.Id == termId).FirstOrDefault();
            if (term == null) return Refuse("termId", "Choose an academic term.");
            if (!IsOpen(term)) return Refuse("termId", "Enrollment for " + term.Name + " is closed.");

            var student = string.IsNullOrEmpty(studentId) ? null : db.Users.Find(u => u.Id == studentId && u.Role == Roles.Student).FirstOrDefault();
            if (student == null) return Refuse("studentId", "That student no longer exists.");
            if (!student.IsActive) return Refuse("studentId", student.StudentNo + "'s account is disabled.");

            Enrollment created;
            string facultyId = null;
            string message;

            lock (WriteLock)
            {
                var st = db.StudentTerms.Find(Builders<StudentTerm>.Filter.Eq(t => t.Id, StudentTerm.KeyOf(student.Id, term.Id))).FirstOrDefault();
                if (st == null) return Refuse("studentId", "Set " + student.StudentNo + " as Regular or Irregular for this term first.");

                var subject = string.IsNullOrEmpty(subjectId) ? null : db.Subjects.Find(s => s.Id == subjectId).FirstOrDefault();
                if (subject == null) return Refuse("subjectId", "Choose a subject.");
                if (!subject.IsActive) return Refuse("subjectId", subject.Code + " is not offered.");

                var section = string.IsNullOrEmpty(sectionId) ? null : db.Sections.Find(s => s.Id == sectionId && s.TermId == term.Id).FirstOrDefault();
                if (section == null) return Refuse("sectionId", "Choose a section of " + term.Name + ".");

                if (Same(st.Status, StudentTerm.Regular) && st.SectionId != section.Id)
                    return Refuse("sectionId", student.StudentNo + " is Regular in another section this term. Tag the student Irregular to use " + section.Name + ".");

                var mine = db.Enrollments.Find(e => e.StudentId == student.Id && e.TermId == term.Id && e.SubjectId == subject.Id).ToList();
                if (mine.Any(IsActiveEnrollment)) return Refuse("subjectId", student.StudentNo + " is already enrolled in " + subject.Code + " this term.");

                var taken = db.Enrollments.Find(e => e.SectionId == section.Id && e.SubjectId == subject.Id && e.TermId == term.Id).ToList()
                    .Where(IsActiveEnrollment).Select(e => e.StudentId).Distinct().Count();
                if (taken >= section.Capacity)
                    return Refuse("sectionId", "Section " + section.Name + " is full for " + subject.Code + " (" + taken + " of " + section.Capacity + " seats taken).");

                created = new Enrollment
                {
                    Id = NewId("e"),
                    StudentId = student.Id,
                    TermId = term.Id,
                    SectionId = section.Id,
                    SubjectId = subject.Id,
                    Status = "Enrolled",
                    EnrolledAt = DateTime.UtcNow
                };
                db.Enrollments.InsertOne(created);

                var course = db.Courses.Find(c => c.SectionId == section.Id && c.SubjectId == subject.Id && c.TermId == term.Id).FirstOrDefault();
                facultyId = course == null ? null : course.FacultyId;
                message = student.StudentNo + " is enrolled in " + subject.Code + " (" + section.Name + ").";
            }

            // Put the student on the class list now (and notify them) if a professor already created the class.
            try { ClassService.SyncFacultyRosters(facultyId); } catch (Exception) { /* the roster also syncs when the professor opens the class */ }
            return Done(message);
        }

        public static object DropEnrollment(string enrollmentId, string reason)
        {
            var db = new MongoDbContext();
            string facultyId = null;
            string message;

            lock (WriteLock)
            {
                var row = string.IsNullOrEmpty(enrollmentId) ? null : db.Enrollments.Find(e => e.Id == enrollmentId).FirstOrDefault();
                if (row == null) return Refuse("enrollmentId", "That enrollment no longer exists.");
                if (!IsActiveEnrollment(row)) return Refuse("enrollmentId", "That enrollment was already dropped.");

                var term = db.Terms.Find(t => t.Id == row.TermId).FirstOrDefault();
                if (term != null && !IsOpen(term)) return Refuse("termId", "Enrollment for " + term.Name + " is closed.");

                reason = Squash(reason);
                if (reason.Length > 200) reason = reason.Substring(0, 200);

                db.Enrollments.UpdateOne(e => e.Id == row.Id, Builders<Enrollment>.Update
                    .Set(e => e.Status, Enrollment.Dropped)
                    .Set(e => e.DroppedAt, (DateTime?)DateTime.UtcNow)
                    .Set(e => e.DropReason, reason.Length == 0 ? null : reason));

                var student = db.Users.Find(u => u.Id == row.StudentId).FirstOrDefault();
                var subject = db.Subjects.Find(s => s.Id == row.SubjectId).FirstOrDefault();
                var course = db.Courses.Find(c => c.SectionId == row.SectionId && c.SubjectId == row.SubjectId && c.TermId == row.TermId).FirstOrDefault();
                facultyId = course == null ? null : course.FacultyId;
                message = (student == null ? "The student" : student.StudentNo) + " was dropped from " + (subject == null ? "the subject" : subject.Code) + ". Grades and history are kept.";
            }

            try { ClassService.SyncFacultyRosters(facultyId); } catch (Exception) { /* the roster also syncs when the professor opens the class */ }
            return Done(message);
        }

        // ================================================================
        // Used by the other Admin pages (Accounts, Academic terms) to protect Registrar data
        // ================================================================

        /// <summary>User ids (students) that have enrollment records, mapped to how many.</summary>
        public static Dictionary<string, int> EnrollmentCounts(MongoDbContext db, List<string> userIds)
        {
            if (userIds.Count == 0) return new Dictionary<string, int>();
            return db.Enrollments.Find(Builders<Enrollment>.Filter.In(e => e.StudentId, userIds)).ToList()
                .GroupBy(e => e.StudentId).ToDictionary(g => g.Key, g => g.Count());
        }

        /// <summary>Why a term still has Registrar data (sections or enrollments) that stops it being deleted; null when it has none.</summary>
        public static string TermRegistrarBlocker(MongoDbContext db, string termId)
        {
            var sections = (int)db.Sections.CountDocuments(s => s.TermId == termId);
            if (sections > 0) return "It has " + sections + " official " + Plural(sections, "section", "sections") + ". Archive it instead.";
            var enrollments = (int)db.Enrollments.CountDocuments(e => e.TermId == termId);
            if (enrollments > 0) return "It has " + enrollments + " enrollment " + Plural(enrollments, "record", "records") + ". Archive it instead.";
            return null;
        }
    }
}
