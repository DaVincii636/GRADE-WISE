using System;
using System.Collections.Generic;
using MongoDB.Bson.Serialization.Attributes;

namespace GradeWise.Models
{
    /// <summary>The kinds of notification a student or an instructor can receive.</summary>
    public static class NotificationKinds
    {
        public const string Scores = "scores";
        public const string Categories = "categories";
        public const string Enrolled = "enrolled";
        public const string Removed = "removed";
        /// <summary>To the instructor: a student sent a grade appeal.</summary>
        public const string AppealSubmitted = "appeal-submitted";

        /// <summary>To the student: the instructor approved the appeal (and corrected the score).</summary>
        public const string AppealApproved = "appeal-approved";

        /// <summary>To the student: the instructor rejected the appeal.</summary>
        public const string AppealRejected = "appeal-rejected";
    }

    /// <summary>
    /// A stored message for one user: a student (scores, categories, enrollment, appeal results) or an instructor
    /// (new grade appeals). The recipient's user id is kept in <see cref="StudentId"/> so stored messages keep working.
    /// </summary>
    public class Notification
    {
        public string Id { get; set; }
        [BsonElement("notification_id")]
        public string NotificationId
        {
            get { return Id; }
            set { Id = value; }
        }

        /// <summary>The recipient's user id (a student or, for appeal notices, the instructor).</summary>
        public string StudentId { get; set; }

        /// <summary>The recipient's role (<see cref="Roles.Student"/> or <see cref="Roles.Faculty"/>). Null on older messages, which are all for students.</summary>
        public string RecipientRole { get; set; }

        public string CourseId { get; set; }

        public string CourseCode { get; set; }

        /// <summary>The grade appeal this message is about (appeal notices only), so it can open that appeal and be marked read once it is decided. Null on older messages.</summary>
        [BsonIgnoreIfNull]
        public string AppealId { get; set; }

        /// <summary>One of <see cref="NotificationKinds"/>.</summary>
        public string Kind { get; set; }

        public string Title { get; set; }

        public string Message { get; set; }

        [BsonDateTimeOptions(Kind = DateTimeKind.Utc)]
        public DateTime CreatedAtUtc { get; set; }

        public bool IsRead { get; set; }
    }

    /// <summary>Everything the bell dropdown needs to draw itself.</summary>
    public class NotificationBellViewModel
    {
        /// <summary>Newest first, at most 50.</summary>
        public List<Notification> Items { get; set; } = new List<Notification>();

        public int Unread { get; set; }
    }
}
