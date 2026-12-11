using System;
using System.Collections.Generic;
using GradeWise.Models;
using GradeWise.Services;

namespace GradeWise.Models
{
    /// <summary>One row of the "My courses" table.</summary>
    public class CourseListItem
    {
        public string Id { get; set; }
        public string Code { get; set; }
        public string Name { get; set; }
        public string Term { get; set; }
        public string Section { get; set; }
        public int StudentCount { get; set; }
        public int CategoryCount { get; set; }
        public double WeightTotal { get; set; }
        /// <summary>Class average for the course's reflected scope.</summary>
        public double? ClassAverage { get; set; }

        /// <summary>Label of that scope, e.g. "Midterm".</summary>
        public string ScopeLabel { get; set; }

        /// <summary>Student-category cells that still have no score.</summary>
        public int MissingScores { get; set; }
    }

    public class CourseListViewModel
    {
        public List<CourseListItem> Courses { get; set; } = new List<CourseListItem>();
        public int StudentCount { get; set; }
        public int MissingScores { get; set; }
        /// <summary>Subjects the administrator authorized this faculty member to teach (admin Faculty page).</summary>
        public List<Subject> AuthorizedSubjects { get; set; } = new List<Subject>();

        /// <summary>Terms to pick from (newest first).</summary>
        public List<AcademicTerm> Terms { get; set; } = new List<AcademicTerm>();
        /// <summary>The term the page is showing, or "all" for every term.</summary>
        public string SelectedTermId { get; set; }
        /// <summary>Name of that term; empty when showing all terms.</summary>
        public string SelectedTermName { get; set; }
        /// <summary>How many of this faculty member's classes exist for each authorized subject (by subject code) in the shown term(s).</summary>
        public Dictionary<string, int> ClassesBySubjectCode { get; set; } = new Dictionary<string, int>(StringComparer.OrdinalIgnoreCase);
    }

    /// <summary>One student's row in the score entry table.</summary>
    public class ScoreRow
    {
        public string StudentId { get; set; }
        public string StudentNo { get; set; }
        public string FullName { get; set; }

        /// <summary>Text shown in each score box, one per category (same order as the course categories).</summary>
        public List<string> Inputs { get; set; } = new List<string>();

        /// <summary>True for each box whose text is not a valid score.</summary>
        public List<bool> Invalid { get; set; } = new List<bool>();

        /// <summary>Whole-course result (effective weights, out of 100).</summary>
        public GradeResult Result { get; set; }

        /// <summary>Midterm only (raw weights, out of 100).</summary>
        public GradeResult MidtermResult { get; set; }

        /// <summary>Final Term only (raw weights, out of 100).</summary>
        public GradeResult FinalResult { get; set; }

        /// <summary>Result for the course's reflected scope (what the boxes and the class numbers use).</summary>
        public GradeResult ScopeResult { get; set; }

        /// <summary>The Final Grade is Incomplete (INC): see GradeCalculator.IsIncomplete.</summary>
        public bool Incomplete { get; set; }

        /// <summary>One entry per course category (same order as the course categories): its assessment boxes, Total and PS.</summary>
        public List<CategoryCells> CategoryCells { get; set; } = new List<CategoryCells>();
    }

    /// <summary>
    /// One student's boxes for one category, like one block of the class record
    /// (numbered columns, Total and PS).
    /// </summary>
    public class CategoryCells
    {
        /// <summary>Text of each assessment box, in the order of the category's assessments.</summary>
        public List<string> Inputs { get; set; } = new List<string>();

        /// <summary>True for each box whose text is not a valid score.</summary>
        public List<bool> Invalid { get; set; } = new List<bool>();

        /// <summary>Sum of the entered scores. Null when nothing is entered.</summary>
        public double? Total { get; set; }

        /// <summary>Highest possible total of the assessments that have a score entered.</summary>
        public double GradedMax { get; set; }

        /// <summary>PS: Total / GradedMax x 100. Null when nothing is entered.</summary>
        public double? Percent { get; set; }
    }

    public class CourseDetailViewModel
    {
        public string CourseId { get; set; }
        public string Code { get; set; }
        public string Name { get; set; }
        public string Term { get; set; }
        public string Section { get; set; }
        public List<GradeCategory> Categories { get; set; } = new List<GradeCategory>();
        public double WeightTotal { get; set; }

        /// <summary>Selected tab: "midterm" (default), "final-term" or "final-grade".</summary>
        public string ActiveTab { get; set; } = "midterm";

        /// <summary>Raw weight total of the Midterm categories (should be 100).</summary>
        public double MidtermTotal { get; set; }

        /// <summary>Raw weight total of the Final Term categories (should be 100).</summary>
        public double FinalTotal { get; set; }

        public bool MidtermSet
        {
            get { return Categories.Exists(c => GradePeriods.Normalize(c.Period) == GradePeriods.Midterm); }
        }

        public bool FinalSet
        {
            get { return Categories.Exists(c => GradePeriods.Normalize(c.Period) == GradePeriods.FinalTerm); }
        }

        /// <summary>Both periods have categories and each totals 100.</summary>
        public bool PeriodsOk
        {
            get
            {
                return MidtermSet && FinalSet
                    && GradeCalculator.IsFullWeight(MidtermTotal)
                    && GradeCalculator.IsFullWeight(FinalTotal);
            }
        }

        /// <summary>The course's reflected scope key: "midterm", "final-term" or "final-grade".</summary>
        public string Scope { get; set; } = GradeScopes.Midterm;

        public string ScopeLabel { get; set; }

        /// <summary>The scope has categories and they total 100 (Final Grade: both periods).</summary>
        public bool ScopeReady { get; set; }

        /// <summary>Equivalent grade of the class average for the scope.</summary>
        public double? Equivalent { get; set; }

        /// <summary>Current values and choices for the Edit course window.</summary>
        public CreateCourseViewModel EditCourse { get; set; } = new CreateCourseViewModel();

        public List<ScoreRow> Rows { get; set; } = new List<ScoreRow>();
        public ClassSummary Summary { get; set; }
        public List<string> Errors { get; set; } = new List<string>();

        public bool WeightsOk
        {
            get { return Categories.Count > 0 && GradeCalculator.IsFullWeight(WeightTotal); }
        }
    }

    public class EnrollViewModel
    {
        public string CourseId { get; set; }
        public string Code { get; set; }
        public string Name { get; set; }
        public string Term { get; set; }
        public List<User> Enrolled { get; set; } = new List<User>();

        /// <summary>Active students who are not in the course yet.</summary>
        public List<User> Available { get; set; } = new List<User>();
    }

    /// <summary>One row of the categories form. Original is the name it had when the page was opened ("" for a new row).</summary>
    public class CategoryRow
    {
        public string Original { get; set; }
        public string Name { get; set; }
        public string Period { get; set; } = GradePeriods.Midterm;

        /// <summary>"Class Standing" or "Exam".</summary>
        public string Group { get; set; } = GradeGroups.ClassStanding;

        public string Weight { get; set; }
    }

    public class CategoriesViewModel
    {
        public string CourseId { get; set; }
        public string Code { get; set; }
        public string Name { get; set; }
        public string Term { get; set; }
        public List<CategoryRow> Rows { get; set; } = new List<CategoryRow>();
        public List<string> Errors { get; set; } = new List<string>();
    }

    /// <summary>One student's row on the single-assessment score page.</summary>
    public class AssessmentScoreRow
    {
        public string StudentId { get; set; }
        public string StudentNo { get; set; }
        public string FullName { get; set; }

        /// <summary>Score text for the box (empty when not graded yet).</summary>
        public string Score { get; set; }
    }

    /// <summary>Score entry for one assessment (e.g. "Quiz 1") of one category.</summary>
    public class AssessmentScoreViewModel
    {
        public string CourseId { get; set; }
        public string CategoryName { get; set; }
        public string AssessmentId { get; set; }
        public string AssessmentName { get; set; }

        /// <summary>Highest possible score of this assessment.</summary>
        public double MaxScore { get; set; } = 100;

        /// <summary>Text of the name box of the edit fields (what was typed when the last save failed).</summary>
        public string EditName { get; set; }

        /// <summary>Text of the highest possible score box of the edit fields.</summary>
        public string EditMax { get; set; }

        /// <summary>"Midterm" or "Final Term".</summary>
        public string Period { get; set; }

        public List<AssessmentScoreRow> Rows { get; set; } = new List<AssessmentScoreRow>();
        public List<string> Errors { get; set; } = new List<string>();
    }

    public class CreateCourseViewModel
    {
        public string Code { get; set; }
        public string Name { get; set; }
        public string Section { get; set; }
        public string Term { get; set; }
        public List<string> SectionNames { get; set; } = new List<string>();
        public List<string> TermNames { get; set; } = new List<string>();
        public List<string> Errors { get; set; } = new List<string>();
    }
}
