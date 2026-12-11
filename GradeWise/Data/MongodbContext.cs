using System;
using System.Configuration;
using MongoDB.Bson;
using MongoDB.Driver;
using MongoDB.Driver.GridFS;
using GradeWise.Models;

namespace GradeWise.Data
{
    public class MongoDbContext
    {
        private static readonly Lazy<IMongoDatabase> SharedDatabase =
            new Lazy<IMongoDatabase>(() =>
            {
                var settings = MongoClientSettings.FromConnectionString(
                    ConfigurationManager.ConnectionStrings["MongoConnection"].ConnectionString);

                settings.MinConnectionPoolSize = 3;
                // Routers, firewalls and VPNs silently drop connections that sit idle for a minute or two. A pooled
                // connection that was dropped like that makes the next request hang (MongoConnectionException,
                // "receiving a message from the server"). Retire idle connections before that happens.
                settings.MaxConnectionIdleTime = TimeSpan.FromSeconds(45);
                settings.ServerSelectionTimeout = TimeSpan.FromSeconds(10);
                settings.ConnectTimeout = TimeSpan.FromSeconds(10);
                // Give up on a stalled connection after 20 s (instead of waiting about 38 s) so the driver's automatic
                // retry can use a fresh connection.
                settings.SocketTimeout = TimeSpan.FromSeconds(20);
                settings.RetryWrites = true;
                settings.RetryReads = true;

                return new MongoClient(settings).GetDatabase("GradeWiseDb");
            }, System.Threading.LazyThreadSafetyMode.PublicationOnly);

        private readonly IMongoDatabase _database;

        public MongoDbContext()
        {
            _database = SharedDatabase.Value;
        }

        // Existing collections
        public IMongoCollection<User> Users => _database.GetCollection<User>("Users");
        public IMongoCollection<Course> Courses => _database.GetCollection<Course>("Courses");
        public IMongoCollection<GradeRecord> Grades => _database.GetCollection<GradeRecord>("Grades");
        public IMongoCollection<AcademicTerm> Terms => _database.GetCollection<AcademicTerm>("Terms");
        public IMongoCollection<ScoreSnapshot> Snapshots => _database.GetCollection<ScoreSnapshot>("Snapshots");
        public IMongoCollection<Notification> Notifications => _database.GetCollection<Notification>("Notifications");

        // The Registrar's data (written by the Admin side, read by the faculty class pages)
        public IMongoCollection<AcademicProgram> Programs => _database.GetCollection<AcademicProgram>("Programs");
        public IMongoCollection<Subject> Subjects => _database.GetCollection<Subject>("Subjects");
        public IMongoCollection<Section> Sections => _database.GetCollection<Section>("Sections");
        public IMongoCollection<FacultySubjects> FacultySubjects => _database.GetCollection<FacultySubjects>("FacultySubjects");
        public IMongoCollection<Enrollment> Enrollments => _database.GetCollection<Enrollment>("Enrollments");
        public IMongoCollection<StudentTerm> StudentTerms => _database.GetCollection<StudentTerm>("StudentTerms");

        // Grade appeals and their pictures (GridFS bucket "appealPictures")
        public IMongoCollection<GradeAppeal> Appeals => _database.GetCollection<GradeAppeal>("appeals");
        public IGridFSBucket AppealPictures => new GridFSBucket(_database, new GridFSBucketOptions { BucketName = "appealPictures" });

        // Migration method
        public void AddReadableIdFields()
        {
            AddReadableIdField("Courses", "course_id");
            AddReadableIdField("Users", "user_id");
            AddReadableIdField("Grades", "grade_id");
            AddReadableIdField("Terms", "term_id");
            AddReadableIdField("Snapshots", "snapshot_id");
            AddReadableIdField("Notifications", "notification_id");
            AddReadableIdField("appeals", "appeal_id");
        }

        private void AddReadableIdField(string collectionName, string fieldName)
        {
            var collection = _database.GetCollection<BsonDocument>(collectionName);

            var documents = collection
                .Find(FilterDefinition<BsonDocument>.Empty)
                .ToList();

            foreach (var document in documents)
            {
                var id = document["_id"];

                string readableId = id.IsString
                    ? id.AsString
                    : id.ToString();

                var filter = Builders<BsonDocument>.Filter.Eq("_id", id);

                var update = Builders<BsonDocument>.Update
                    .Set(fieldName, readableId);

                collection.UpdateOne(filter, update);
            }
        }
    }
}
