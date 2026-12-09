using MongoDB.Bson.Serialization.Attributes;
using System;
using System.Collections.Generic;

namespace GradeWise.Models
{
    /// <summary>A student's score in one category. Score is null until it is graded.</summary>
    public class ScoreEntry
    {
        /// <summary>Matches a <see cref="GradeCategory.Name"/> in the course.</summary>
        public string Category { get; set; }

        public double? Score { get; set; }

        /// <summary>Individual scores keyed by the assessment definition on the course.</summary>
        public List<AssessmentScoreEntry> AssessmentScores { get; set; } = new List<AssessmentScoreEntry>();
    }

    public class AssessmentScoreEntry
    {
        public string AssessmentId { get; set; }
        public double? Score { get; set; }

        /// <summary>
        /// When this score was first entered or last changed (UTC). Saving without changing the score leaves it alone.
        /// A grade appeal must be sent within 5 weekdays after it. Null for scores saved before appeals existed.
        /// </summary>
        [BsonDateTimeOptions(Kind = DateTimeKind.Utc)]
        public DateTime? PostedAtUtc { get; set; }
    }

    /// <summary>Grades of one student in one course.</summary>
    public class GradeRecord
    {
        public string Id { get; set; }
        [BsonElement("grade_id")]
        public string GradeId
        {
            get { return Id; }
            set { Id = value; }
        }

        public string CourseId { get; set; }

        public string StudentId { get; set; }

        public List<ScoreEntry> Scores { get; set; } = new List<ScoreEntry>();
    }
}
