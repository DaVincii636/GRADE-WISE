using System;
using System.Collections.Generic;
using MongoDB.Bson.Serialization.Attributes;

namespace GradeWise.Models
{
    /// <summary>The three states of a grade appeal. Stored as plain strings.</summary>
    public static class AppealStatuses
    {
        public const string Pending = "Pending";
        public const string Approved = "Approved";
        public const string Rejected = "Rejected";
    }

    /// <summary>
    /// Why a score can or cannot be appealed right now. "Open" is the only state that can be picked.
    /// </summary>
    public static class AppealScoreStates
    {
        /// <summary>Nothing entered yet, so there is nothing to appeal.</summary>
        public const string NotGraded = "not-graded";
        public const string Open = "open";
        /// <summary>This assessment already has a Pending appeal.</summary>
        public const string Pending = "pending";
        /// <summary>The 5 weekday window after the score was posted is over.</summary>
        public const string Ended = "ended";
        /// <summary>This assessment already has 3 appeals (rejected ones count).</summary>
        public const string Limit = "limit";
        /// <summary>The student has 3 pending appeals in this course.</summary>
        public const string Locked = "locked";
    }

    /// <summary>A student's request to correct one assessment score. Stored in the "appeals" collection.</summary>
    public class GradeAppeal
    {
        public string Id { get; set; }
        [BsonElement("appeal_id")]
        public string AppealId
        {
            get { return Id; }
            set { Id = value; }
        }

        public string CourseId { get; set; }

        public string StudentId { get; set; }

        /// <summary>Name of the category of the appealed assessment.</summary>
        public string Category { get; set; }

        public string AssessmentId { get; set; }

        /// <summary>Required, up to 100 characters.</summary>
        public string Title { get; set; }

        /// <summary>Required, up to 1000 characters.</summary>
        public string Explanation { get; set; }

        /// <summary>The score on record at the time the appeal was sent.</summary>
        public double RecordedScore { get; set; }

        /// <summary>The score the student says is correct.</summary>
        public double ClaimedScore { get; set; }

        /// <summary>Ids of the pictures stored in MongoDB GridFS (bucket "appealPictures").</summary>
        public List<string> PictureIds { get; set; } = new List<string>();

        /// <summary>One of <see cref="AppealStatuses"/>.</summary>
        public string Status { get; set; } = AppealStatuses.Pending;

        /// <summary>Filled when the instructor approves.</summary>
        public double? FinalScore { get; set; }

        /// <summary>The instructor's reason (required on rejection).</summary>
        public string FacultyReply { get; set; }

        [BsonDateTimeOptions(Kind = DateTimeKind.Utc)]
        public DateTime CreatedAtUtc { get; set; }

        [BsonDateTimeOptions(Kind = DateTimeKind.Utc)]
        public DateTime? ResolvedAtUtc { get; set; }
    }

    /// <summary>One assessment line of the "Appeal a grade" score picker.</summary>
    public class AppealScoreRow
    {
        public string Period { get; set; }
        public string Category { get; set; }
        public string AssessmentId { get; set; }
        public string AssessmentName { get; set; }
        public double MaxScore { get; set; }

        /// <summary>The recorded score, or null while not graded.</summary>
        public double? Score { get; set; }

        /// <summary>One of <see cref="AppealScoreStates"/>.</summary>
        public string State { get; set; }

        /// <summary>Short text shown beside a score that cannot be picked ("Pending", "Appeal period ended", "3 appeals used").</summary>
        public string Reason { get; set; }

        public bool CanAppeal { get { return State == AppealScoreStates.Open; } }
    }

    /// <summary>One line of the student's "My appeals" panel.</summary>
    public class AppealListItem
    {
        public string Id { get; set; }
        public string Title { get; set; }
        public string Category { get; set; }
        public string AssessmentName { get; set; }
        public double RecordedScore { get; set; }
        public double ClaimedScore { get; set; }
        public double? FinalScore { get; set; }
        public string Status { get; set; }
        public string FacultyReply { get; set; }
        public DateTime CreatedAtUtc { get; set; }
        public DateTime? ResolvedAtUtc { get; set; }
        public List<string> PictureIds { get; set; } = new List<string>();
    }

    /// <summary>Everything the student course page needs for the appeal button, its two modals and the My appeals panel.</summary>
    public class AppealPanelViewModel
    {
        /// <summary>False when the course could not be read, so the page simply hides the appeal feature.</summary>
        public bool Available { get; set; }

        public string CourseId { get; set; }

        public int PendingCount { get; set; }

        public int MaxPending { get; set; }

        /// <summary>True when the student already has the most pending appeals allowed in this course.</summary>
        public bool AllLocked { get { return PendingCount >= MaxPending; } }

        public int MaxPictures { get; set; }

        public int MaxPictureMb { get; set; }

        public int MaxTitleLength { get; set; }

        public int MaxExplanationLength { get; set; }

        /// <summary>The scores of the terms the instructor released, in table order.</summary>
        public List<AppealScoreRow> Rows { get; set; } = new List<AppealScoreRow>();

        /// <summary>The student's appeals in this course, newest first.</summary>
        public List<AppealListItem> Items { get; set; } = new List<AppealListItem>();
    }

    /// <summary>The outcome of sending an appeal.</summary>
    public class AppealSubmitResult
    {
        public bool Ok { get; set; }

        public string Message { get; set; }

        public List<string> Errors { get; set; } = new List<string>();

        public GradeAppeal Appeal { get; set; }
    }

    /// <summary>One stored picture, ready to be sent to the browser.</summary>
    public class AppealPictureData
    {
        public byte[] Bytes { get; set; }

        /// <summary>"image/jpeg" or "image/png", decided from the file's content.</summary>
        public string ContentType { get; set; }
    }
}
