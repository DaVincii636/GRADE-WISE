using System;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using GradeWise.Data;
using GradeWise.Models;
using MongoDB.Driver;

namespace GradeWise.Services
{
    public static class StudentService
    {
        public const int MinClassSize = 3;
        /// <summary>A student who has no score in a category yet is not part of that average, so the other students alone need to reach this many.</summary>
        public const int MinOtherStudentsForUngraded = 2;

        public static StudentDashboardViewModel GetDashboard(string studentId, string requestedCourseId, User student = null)
        {
            var model = new StudentDashboardViewModel { MinClassSize = MinClassSize };
            var db = new MongoDbContext();

            var me = student != null && student.Id == studentId
                ? student
                : db.Users.Find(u => u.Id == studentId).FirstOrDefault();
            model.StudentName = me == null ? null : me.FullName;
            model.StudentNo = me == null ? null : me.StudentNo;

            var mine = db.Courses
                .Find(c => c.StudentIds.Contains(studentId))
                .SortBy(c => c.Code)
                .ThenBy(c => c.Name)
                .ToList();

            if (mine.Count == 0)
            {
                model.Courses = CourseOptions(db, mine);
                return model;
            }

            // FIX: Removed Task.Run. It's an anti-pattern in ASP.NET MVC.
            var course = mine.FirstOrDefault(c => c.Id == requestedCourseId) ?? mine[0];

            CourseService.EnsureGradeIntegrity(db, course);
            FillCourse(db, model, course, studentId);

            model.Courses = CourseOptions(db, mine);
            return model;
        }

        /// <summary>The "My courses" list: every course with what the student has earned so far in its shown term.</summary>
        public static StudentDashboardViewModel GetCourseList(string studentId)
        {
            var model = new StudentDashboardViewModel { MinClassSize = MinClassSize };
            var db = new MongoDbContext();

            var mine = db.Courses
                .Find(c => c.StudentIds.Contains(studentId))
                .SortBy(c => c.Code)
                .ThenBy(c => c.Name)
                .ToList();

            model.Courses = CourseOptions(db, mine);
            model.HasCourse = mine.Count > 0;

            for (var i = 0; i < mine.Count; i++)
            {
                var course = mine[i];
                CourseService.EnsureGradeIntegrity(db, course);
                var scope = GradeScopes.Normalize(course.ReflectedScope);
                var result = GradeCalculator.CalculateScope(course.Categories, ScoresOf(db, course, studentId), scope);
                var option = model.Courses[i];
                option.ScopeLabel = GradeScopes.Label(scope);
                option.Earned = result.Earned;
                option.EarnedGrade = result.EarnedOrNull;
                option.RemainingWeight = result.RemainingWeight;
                option.Ready = GradeCalculator.ScopeCategories(course.Categories, scope).Any()
                    && GradeCalculator.ScopeReady(course.Categories, scope);
            }

            return model;
        }

        /// <summary>
        /// Enrolled subjects page: this student's own official enrollment (never anyone else's), by term.
        /// { terms: [ { id, name, isCurrent, status, sectionName } ], classes: [ { termId, subjectCode, subjectTitle,
        /// units, sectionName, facultyName, classId } ] }. Dropped subjects are not listed.
        /// </summary>
        public static object GetEnrolledSubjects(string studentId)
        {
            var db = new MongoDbContext();

            var rows = db.Enrollments.Find(e => e.StudentId == studentId).ToList()
                .Where(e => !string.Equals((e.Status ?? string.Empty).Trim(), Enrollment.Dropped, StringComparison.OrdinalIgnoreCase))
                .ToList();

            // Put the student on the class list of every class they are officially enrolled in (same sync the professor's pages run).
            SyncMyClasses(db, rows);

            var studentTerms = db.StudentTerms.Find(t => t.StudentId == studentId).ToList();
            var termIds = rows.Select(e => e.TermId).Concat(studentTerms.Select(t => t.TermId)).Where(id => !string.IsNullOrEmpty(id)).Distinct().ToList();

            var allTerms = db.Terms.Find(_ => true).ToList();
            var terms = allTerms
                .Where(t => t.IsCurrent || termIds.Contains(t.Id))
                .OrderByDescending(t => t.IsCurrent)
                .ThenByDescending(t => t.StartDate ?? DateTime.MinValue)
                .ThenBy(t => t.Name)
                .ToList();

            var subjects = db.Subjects.Find(_ => true).ToList().ToDictionary(x => x.Id);
            var sectionIds = rows.Select(e => e.SectionId).Concat(studentTerms.Select(t => t.SectionId)).Where(id => !string.IsNullOrEmpty(id)).Distinct().ToList();
            var sections = db.Sections.Find(Builders<Section>.Filter.In(x => x.Id, sectionIds)).ToList().ToDictionary(x => x.Id);
            var courses = sectionIds.Count == 0
                ? new List<Course>()
                : db.Courses.Find(Builders<Course>.Filter.In(c => c.SectionId, sectionIds)).ToList();
            var facultyIds = courses.Select(c => c.FacultyId).Where(id => !string.IsNullOrEmpty(id)).Distinct().ToList();
            var faculty = facultyIds.Count == 0
                ? new Dictionary<string, User>()
                : db.Users.Find(Builders<User>.Filter.In(u => u.Id, facultyIds)).ToList().ToDictionary(u => u.Id);

            var termList = terms.Select(t =>
            {
                var st = studentTerms.FirstOrDefault(x => x.TermId == t.Id);
                Section own = null;
                if (st != null && !string.IsNullOrEmpty(st.SectionId)) sections.TryGetValue(st.SectionId, out own);
                return new
                {
                    id = t.Id,
                    name = t.Name,
                    isCurrent = t.IsCurrent,
                    status = st == null ? string.Empty : (st.Status ?? string.Empty),
                    sectionName = own == null ? string.Empty : own.Name
                };
            }).ToList();

            var classes = rows.Select(e =>
            {
                Subject subject;
                subjects.TryGetValue(e.SubjectId ?? string.Empty, out subject);
                Section section;
                sections.TryGetValue(e.SectionId ?? string.Empty, out section);
                var course = courses.FirstOrDefault(c => c.SectionId == e.SectionId && c.SubjectId == e.SubjectId && c.TermId == e.TermId);
                User teacher = null;
                if (course != null && !string.IsNullOrEmpty(course.FacultyId)) faculty.TryGetValue(course.FacultyId, out teacher);
                return new
                {
                    termId = e.TermId,
                    subjectCode = subject == null ? string.Empty : subject.Code,
                    subjectTitle = subject == null ? string.Empty : subject.Title,
                    units = subject == null ? 0 : subject.Units,
                    sectionName = section == null ? string.Empty : section.Name,
                    facultyName = teacher == null ? string.Empty : (!string.IsNullOrWhiteSpace(teacher.FullName) ? teacher.FullName : (teacher.Email ?? string.Empty)),
                    // Only a class this student is on the roster of can be opened (the class page checks the same).
                    classId = course != null && course.StudentIds != null && course.StudentIds.Contains(studentId) ? course.Id : string.Empty
                };
            }).Where(c => !string.IsNullOrEmpty(c.subjectCode)).ToList();

            return new { terms = termList, classes };
        }

        /// <summary>Syncs the rosters of the professors who teach this student's enrolled classes, so My courses and class pages match the Registrar.</summary>
        public static void SyncMyClasses(string studentId)
        {
            var db = new MongoDbContext();
            var rows = db.Enrollments.Find(e => e.StudentId == studentId).ToList()
                .Where(e => !string.Equals((e.Status ?? string.Empty).Trim(), Enrollment.Dropped, StringComparison.OrdinalIgnoreCase))
                .ToList();
            SyncMyClasses(db, rows);
        }

        private static void SyncMyClasses(MongoDbContext db, List<Enrollment> rows)
        {
            try
            {
                var sectionIds = rows.Select(e => e.SectionId).Where(id => !string.IsNullOrEmpty(id)).Distinct().ToList();
                if (sectionIds.Count == 0) return;
                var facultyIds = db.Courses.Find(Builders<Course>.Filter.In(c => c.SectionId, sectionIds)).ToList()
                    .Where(c => rows.Any(e => e.SectionId == c.SectionId && e.SubjectId == c.SubjectId && e.TermId == c.TermId))
                    .Select(c => c.FacultyId).Where(id => !string.IsNullOrEmpty(id)).Distinct().ToList();
                foreach (var facultyId in facultyIds) ClassService.SyncFacultyRosters(facultyId);
            }
            catch (Exception)
            {
                // the roster also syncs when the professor opens the class
            }
        }

        public static WhatIfViewModel GetWhatIf(string studentId, string requestedCourseId)
        {
            var model = new WhatIfViewModel();
            var db = new MongoDbContext();

            var mine = db.Courses
                .Find(c => c.StudentIds.Contains(studentId))
                .SortBy(c => c.Code)
                .ThenBy(c => c.Name)
                .ToList();

            model.Courses = CourseOptions(db, mine);
            if (mine.Count == 0) return model;

            var course = mine.FirstOrDefault(c => c.Id == requestedCourseId) ?? mine[0];
            CourseService.EnsureGradeIntegrity(db, course);
            var scope = GradeScopes.Normalize(course.ReflectedScope);
            var scores = ScoresOf(db, course, studentId);
            var result = GradeCalculator.CalculateScope(course.Categories, scores, scope);

            model.HasCourse = true;
            model.SelectedId = course.Id;
            model.Code = course.Code;
            model.Name = course.Name;
            model.Term = course.Term;
            model.Scope = scope;
            model.ScopeLabel = GradeScopes.Label(scope);
            model.ScopeHasCategories = GradeCalculator.ScopeCategories(course.Categories, scope).Any();
            model.HasCategories = model.ScopeHasCategories;
            model.WeightTotal = GradeCalculator.ScopeTotal(course.Categories, scope);
            model.WeightsOk = GradeCalculator.ScopeReady(course.Categories, scope);
            model.Average = result.Average;
            model.Equivalent = GradeCalculator.EquivalentFromEarned(result);
            model.Earned = result.Earned;
            model.RemainingWeight = result.RemainingWeight;
            model.NothingLeft = model.WeightsOk && result.RemainingWeight <= GradeCalculator.WeightTolerance;

            model.DefaultScore = result.Average.HasValue
                ? Math.Max(0, Math.Min(100, Math.Round(result.Average.Value)))
                : 75;

            var perTerm = new Dictionary<string, int>();
            foreach (var category in GradeCalculator.ScopeCategories(course.Categories, scope))
            {
                var own = FindScore(scores, category.Name);
                var weight = GradeCalculator.ScopeWeight(category, scope);
                var period = GradePeriods.Normalize(category.Period);
                var group = GradeGroups.Normalize(category.Group);

                int position;
                perTerm.TryGetValue(period, out position);
                perTerm[period] = position + 1;
                model.Positions[period + "|" + category.Name] = position;

                if (own.HasValue)
                {
                    model.Graded.Add(new BreakdownRow
                    {
                        Category = category.Name,
                        Period = period,
                        Group = group,
                        Weight = weight,
                        Score = own,
                        WeightedPoints = weight * own.Value / 100.0
                    });
                }
                else
                {
                    model.Ungraded.Add(new GradeCategory { Name = category.Name, Period = period, Group = group, Weight = weight });
                }
            }

            model.Scale = GradeCalculator.Scale();
            return model;
        }

        private static List<StudentCourseOption> CourseOptions(MongoDbContext db, List<Course> courses)
        {
            var facultyIds = courses
                .Select(c => c.FacultyId)
                .Where(id => !string.IsNullOrEmpty(id))
                .Distinct()
                .ToList();

            var names = new Dictionary<string, string>();
            if (facultyIds.Count > 0)
            {
                foreach (var teacher in db.Users.Find(u => facultyIds.Contains(u.Id)).ToList())
                {
                    names[teacher.Id] = teacher.FullName;
                }
            }

            return courses.Select(c => new StudentCourseOption
            {
                Id = c.Id,
                Code = c.Code,
                Name = c.Name,
                FacultyName = FacultyNameOf(names, c.FacultyId),
                Term = c.Term,
                Section = c.Section
            }).ToList();
        }

        private static string FacultyNameOf(Dictionary<string, string> names, string facultyId)
        {
            string name;
            if (!string.IsNullOrEmpty(facultyId) && names.TryGetValue(facultyId, out name) && !string.IsNullOrWhiteSpace(name))
            {
                return name;
            }

            return "Unassigned";
        }

        private static void FillCourse(MongoDbContext db, StudentDashboardViewModel model, Course course, string studentId)
        {
            var historyScope = GradeScopes.Normalize(course.ReflectedScope);
            int hiddenCount;

            // FIX: Straight execution instead of background threads
            var historyPoints = HistoryService.GetHistory(course, studentId, historyScope, out hiddenCount);

            var courseId = course.Id;
            var enrolled = course.StudentIds;
            var records = db.Grades.Find(g => g.CourseId == courseId && enrolled.Contains(g.StudentId)).ToList();
            var byStudent = new Dictionary<string, List<ScoreEntry>>();
            foreach (var record in records)
            {
                if (record.StudentId != null && !byStudent.ContainsKey(record.StudentId))
                {
                    byStudent[record.StudentId] = record.Scores ?? new List<ScoreEntry>();
                }
            }

            var scope = GradeScopes.Normalize(course.ReflectedScope);
            var mine = ScoresFrom(byStudent, studentId);
            var result = GradeCalculator.CalculateScope(course.Categories, mine, scope);

            model.HasCourse = true;
            model.SelectedId = course.Id;
            model.Code = course.Code;
            model.Name = course.Name;
            model.Term = course.Term;
            model.Scope = scope;
            model.ScopeLabel = GradeScopes.Label(scope);
            model.ScopeHasCategories = GradeCalculator.ScopeCategories(course.Categories, scope).Any();
            model.HasCategories = model.ScopeHasCategories;
            model.WeightTotal = GradeCalculator.ScopeTotal(course.Categories, scope);
            model.WeightsOk = GradeCalculator.ScopeReady(course.Categories, scope);
            model.Average = result.Average;
            model.Equivalent = GradeCalculator.EquivalentFromEarned(result);
            model.Earned = result.Earned;
            model.EarnedGrade = result.EarnedOrNull;
            model.RemainingWeight = result.RemainingWeight;
            model.Incomplete = scope == GradeScopes.FinalGrade && GradeCalculator.IsIncomplete(course.Categories, mine);

            model.History = historyPoints;
            model.HistoryHidden = hiddenCount;

            var everyone = course.StudentIds.Select(id => ScoresFrom(byStudent, id)).ToList();
            var earned = everyone.Select(s => GradeCalculator.CalculateScope(course.Categories, s, scope).EarnedOrNull).ToList();
            var summary = GradeCalculator.Summarize(earned);
            model.ClassGraded = summary.Graded;
            model.ClassAverage = summary.Graded >= MinClassSize ? summary.Average : null;

            FillTerms(model, course, mine, everyone, scope);

            foreach (var category in GradeCalculator.ScopeCategories(course.Categories, scope))
            {
                var own = FindScore(mine, category.Name);

                var classScores = everyone
                    .Select(s => FindScore(s, category.Name))
                    .Where(v => v.HasValue)
                    .Select(v => v.Value)
                    .ToList();

                var weight = GradeCalculator.ScopeWeight(category, scope);
                model.Rows.Add(new BreakdownRow
                {
                    Category = category.Name,
                    Period = GradePeriods.Normalize(category.Period),
                    Weight = weight,
                    Score = own,
                    WeightedPoints = own.HasValue ? (double?)(weight * own.Value / 100.0) : null,
                    ClassAverage = classScores.Count >= MinClassSize ? (double?)classScores.Average() : null
                });
            }
        }

        /// <summary>
        /// Builds the term tables the same way the faculty score table is built: Class Standing then Exam,
        /// every assessment box, Total, PS, and the Earned grade and Eq. of each term.
        /// </summary>
        private static void FillTerms(StudentDashboardViewModel model, Course course, List<ScoreEntry> mine, List<List<ScoreEntry>> everyone, string scope)
        {
            model.ActiveTab = scope;
            model.ShowFinalGrade = scope == GradeScopes.FinalGrade;

            var midterm = GradeCalculator.CalculatePeriod(course.Categories, mine, GradePeriods.Midterm);
            var finalTerm = GradeCalculator.CalculatePeriod(course.Categories, mine, GradePeriods.FinalTerm);
            model.MidtermEarned = midterm.EarnedOrNull;
            model.MidtermEquivalent = GradeCalculator.EquivalentFromEarned(midterm);
            model.FinalTermEarned = finalTerm.EarnedOrNull;
            model.FinalTermEquivalent = GradeCalculator.EquivalentFromEarned(finalTerm);

            foreach (var period in GradePeriods.All)
            {
                // Only what the instructor released: one term, or both for the Final Grade.
                if (!GradeScopes.Includes(scope, new GradeCategory { Period = period })) continue;

                var result = period == GradePeriods.Midterm ? midterm : finalTerm;
                var table = new StudentTermTable
                {
                    Period = period,
                    Key = period == GradePeriods.Midterm ? GradeScopes.Midterm : GradeScopes.FinalTerm,
                    WeightTotal = GradeCalculator.PeriodTotal(course.Categories, period),
                    Earned = result.EarnedOrNull,
                    Equivalent = GradeCalculator.EquivalentFromEarned(result)
                };

                var categories = course.Categories
                    .Where(c => GradePeriods.Normalize(c.Period) == period)
                    .OrderBy(c => GradeGroups.Normalize(c.Group) == GradeGroups.Exam ? 1 : 0)
                    .ToList();

                foreach (var category in categories)
                {
                    var entry = mine.FirstOrDefault(s => string.Equals(s.Category, category.Name, StringComparison.OrdinalIgnoreCase));
                    var cell = new StudentCategoryCell
                    {
                        Name = category.Name,
                        Group = GradeGroups.Normalize(category.Group),
                        Weight = category.Weight
                    };

                    double total = 0, gradedMax = 0;
                    var any = false;

                    foreach (var assessment in CourseService.OrderedAssessments(category))
                    {
                        var own = entry == null || entry.AssessmentScores == null
                            ? null
                            : entry.AssessmentScores.FirstOrDefault(a => a.AssessmentId == assessment.Id);

                        cell.Assessments.Add(new StudentAssessmentCell
                        {
                            Name = assessment.Name,
                            MaxScore = assessment.MaxScore,
                            Score = own != null ? own.Score : null
                        });
                        cell.HighestTotal += assessment.MaxScore;

                        if (own != null && own.Score.HasValue)
                        {
                            any = true;
                            total += own.Score.Value;
                            gradedMax += assessment.MaxScore;
                        }
                    }

                    cell.GradedMax = gradedMax;
                    cell.Total = any ? (double?)Math.Round(total, 2) : null;
                    cell.Percent = any && gradedMax > 0 ? (double?)(total / gradedMax * 100.0) : null;
                    table.Categories.Add(cell);

                    // Anonymous class average of the category's PS, only when enough students have a score.
                    var classScores = everyone
                        .Select(s => FindCategoryScore(s, category))
                        .Where(v => v.HasValue)
                        .Select(v => v.Value)
                        .ToList();
                    var neededForAverage = cell.Percent.HasValue ? MinClassSize : MinOtherStudentsForUngraded;
                    if (classScores.Count >= neededForAverage)
                    {
                        model.CategoryAverages.Add(new CategoryAverage { Name = category.Name, Period = period, Average = classScores.Average() });
                    }
                }

                model.Terms.Add(table);
            }
        }

        private static List<ScoreEntry> ScoresFrom(Dictionary<string, List<ScoreEntry>> byStudent, string studentId)
        {
            List<ScoreEntry> scores;
            return studentId != null && byStudent.TryGetValue(studentId, out scores) ? scores : new List<ScoreEntry>();
        }

        private static List<ScoreEntry> ScoresOf(MongoDbContext db, Course course, string studentId)
        {
            var record = db.Grades.Find(g => g.CourseId == course.Id && g.StudentId == studentId).FirstOrDefault();
            return record == null ? new List<ScoreEntry>() : record.Scores;
        }

        /// <summary>
        /// A student's PS in a category. When the category has assessment boxes, the boxes decide (same as the
        /// student's own table); the stored category score is only the fallback.
        /// </summary>
        private static double? FindCategoryScore(IEnumerable<ScoreEntry> scores, GradeCategory category)
        {
            var entry = scores.FirstOrDefault(s => string.Equals(s.Category, category.Name, StringComparison.OrdinalIgnoreCase));
            if (entry == null) return null;
            if (entry.AssessmentScores != null && entry.AssessmentScores.Any(a => a.Score.HasValue))
            {
                var fromBoxes = CourseService.CategoryPercent(entry.AssessmentScores, category);
                if (fromBoxes.HasValue) return fromBoxes;
            }
            return entry.Score;
        }

        private static double? FindScore(IEnumerable<ScoreEntry> scores, string category)
        {
            var entry = scores.FirstOrDefault(s => string.Equals(s.Category, category, StringComparison.OrdinalIgnoreCase));
            return entry == null ? null : entry.Score;
        }
    }
}