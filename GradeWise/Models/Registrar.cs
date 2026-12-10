using System;
using System.Collections.Generic;
using MongoDB.Bson.Serialization.Attributes;

namespace GradeWise.Models
{
    // The Registrar's data (collections Programs, Subjects, Sections, FacultySubjects, Enrollments).
    // The Admin side writes it; the faculty class pages only read it.
    // Extra fields are ignored, so the Admin side can store more without breaking these pages.

    [BsonIgnoreExtraElements]
    public class AcademicProgram
    {
        public string Id { get; set; }
        public string Code { get; set; }
        public string Name { get; set; }
        public int YearLevels { get; set; }
    }

    [BsonIgnoreExtraElements]
    public class Subject
    {
        public string Id { get; set; }
        public string Code { get; set; }
        public string Title { get; set; }
        public double Units { get; set; }
        public bool IsActive { get; set; } = true;
    }

    /// <summary>An official section of one academic term.</summary>
    [BsonIgnoreExtraElements]
    public class Section
    {
        public string Id { get; set; }
        public string TermId { get; set; }
        public string Name { get; set; }
        public string ProgramCode { get; set; }
        public int YearLevel { get; set; }
        public int Capacity { get; set; }
    }

    /// <summary>The subjects one faculty member is authorized to teach. Id = the faculty user's id.</summary>
    [BsonIgnoreExtraElements]
    public class FacultySubjects
    {
        public string Id { get; set; }
        public List<string> SubjectIds { get; set; } = new List<string>();
    }

    /// <summary>One student officially enrolled in one subject of one section in one term.</summary>
    [BsonIgnoreExtraElements]
    public class Enrollment
    {
        public const string Dropped = "Dropped";

        public string Id { get; set; }
        public string StudentId { get; set; }
        public string TermId { get; set; }
        public string SectionId { get; set; }
        public string SubjectId { get; set; }

        /// <summary>"Enrolled" or "Dropped".</summary>
        public string Status { get; set; }

        public DateTime? EnrolledAt { get; set; }
        public DateTime? DroppedAt { get; set; }
    }
}
