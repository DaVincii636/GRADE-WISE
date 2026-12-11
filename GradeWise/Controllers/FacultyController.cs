using GradeWise.Data;
using GradeWise.Models;
using GradeWise.Services;
using MongoDB.Driver;
using System;
using System.Collections.Generic;
using System.Linq;
using System.Text;
using System.Web.Mvc;

namespace GradeWise.Controllers
{
    /// <summary>
    /// Faculty module: courses, enrollment, grading categories, score entry and grade appeal review.
    /// A faculty member can only open the courses they own (the service checks this on every call).
    /// All changes are POST with an anti-forgery token and live in memory (SampleData).
    /// </summary>
    [Authorize(Roles = Roles.Faculty)]
    public class FacultyController : Controller
    {
        // ---------- My courses ----------

        // GET: /Faculty
        public ActionResult Index()
        {
            return View(CourseService.GetCourseList(CurrentFacultyId()));
        }

        // ---------- Official classes ----------
        // The pages read their data from the JSON actions below, which only ever answer with the signed-in
        // professor's own classes.

        // GET: /Faculty/Classes  (My classes: ClassList)
        public ActionResult Classes()
        {
            return View();
        }

        // GET: /Faculty/CreateClass  (authorized subject + official section + open term: CreateClassOptions, SaveClass)
        public ActionResult CreateClass()
        {
            return View();
        }

        // GET: /Faculty/Roster/{id}  (official roster, read only: ClassRoster)
        public ActionResult Roster(string id)
        {
            return View();
        }

        // GET: /Faculty/ClassList
        public ActionResult ClassList()
        {
            var facultyId = CurrentFacultyId();
            if (facultyId == null) return new HttpStatusCodeResult(503);
            return Json(ClassService.GetClassList(facultyId), JsonRequestBehavior.AllowGet);
        }

        // GET: /Faculty/CreateClassOptions
        public ActionResult CreateClassOptions()
        {
            var facultyId = CurrentFacultyId();
            if (facultyId == null) return new HttpStatusCodeResult(503);
            return Json(ClassService.GetCreateOptions(facultyId), JsonRequestBehavior.AllowGet);
        }

        // POST: /Faculty/SaveClass
        [HttpPost]
        [ValidateAntiForgeryToken]
        public ActionResult SaveClass(string termId, string programCode, int? yearLevel, string sectionId, string subjectId)
        {
            var facultyId = CurrentFacultyId();
            if (facultyId == null) return new HttpStatusCodeResult(503);
            return Json(ClassService.SaveClass(facultyId, termId, programCode, yearLevel ?? 0, sectionId, subjectId));
        }

        // GET: /Faculty/ClassRoster?id=
        public ActionResult ClassRoster(string id)
        {
            var facultyId = CurrentFacultyId();
            if (facultyId == null) return new HttpStatusCodeResult(503);
            return Json(ClassService.GetRoster(facultyId, id), JsonRequestBehavior.AllowGet);
        }

        // GET and POST: /Faculty/CreateCourse
        // Replaced by Create class, so every new class uses a subject the administrator authorized and an
        // official section (which is what brings the enrolled students in). Old links still work.
        public ActionResult CreateCourse()
        {
            return RedirectToAction("CreateClass");
        }

        // ---------- One course: score entry ----------

        // GET: /Faculty/Course/{id}
        public ActionResult Course(string id, string tab)
        {
            var facultyId = CurrentFacultyId();
            var model = CourseService.GetDetail(id, facultyId, null, tab);
            if (model == null) return HttpNotFound();

            ViewBag.Appeals = LoadAppeals(facultyId, model.CourseId);
            return View(model);
        }

        // POST: /Faculty/SetScope/{id}
        // Faculty choose which numbers the course reflects. Students see the same numbers.
        [HttpPost]
        [ValidateAntiForgeryToken]
        public ActionResult SetScope(string id, string scope)
        {
            var facultyId = CurrentFacultyId();
            if (CourseService.GetDetail(id, facultyId, null) == null) return HttpNotFound();

            if (!CourseService.SetReflectedScope(id, facultyId, scope)) return HttpNotFound();

            TempData["Message"] = "Now showing " + GradeScopes.Label(scope) + " numbers.";
            return RedirectToAction("Course", new { id = id });   // no tab: opens on the new scope
        }

        // POST: /Faculty/EditCourse/{id}
        [HttpPost]
        [ValidateAntiForgeryToken]
        public ActionResult EditCourse(string id, string code, string name, string section, string term)
        {
            var facultyId = CurrentFacultyId();
            if (CourseService.GetDetail(id, facultyId, null) == null) return HttpNotFound();

            List<string> errors;
            if (!CourseService.UpdateCourse(id, facultyId, code, name, section, term, out errors))
            {
                // Go back to the course; the window opens again by itself with the problems and what was typed.
                TempData["EditCourseErrors"] = errors;
                TempData["EditCourseCode"] = code ?? string.Empty;
                TempData["EditCourseName"] = name ?? string.Empty;
                TempData["EditCourseSection"] = section;
                TempData["EditCourseTerm"] = term ?? string.Empty;
                return RedirectToAction("Course", new { id = id });
            }

            TempData["Message"] = "Course updated.";
            return RedirectToAction("Course", new { id = id });
        }

        // GET: /Faculty/Analytics/{id}?scope=midterm|final-term|final-grade  (no scope = the course's own scope)
        public ActionResult Analytics(string id, string scope)
        {
            var model = ReportService.GetAnalytics(id, CurrentFacultyId(), scope);
            if (model == null) return HttpNotFound();

            return View(model);
        }

        // GET: /Faculty/ExportCsv/{id}?scope=midterm|final-term|final-grade  (no scope = the course's own scope)
        public ActionResult ExportCsv(string id, string scope)
        {
            string fileName;
            var csv = ReportService.BuildClassCsv(id, CurrentFacultyId(), scope, out fileName);
            if (csv == null) return HttpNotFound();

            // The UTF-8 marker at the start makes Excel read names with accents correctly.
            var bytes = new UTF8Encoding(true).GetPreamble().Concat(Encoding.UTF8.GetBytes(csv)).ToArray();
            return File(bytes, "text/csv", fileName);
        }

        // POST: /Faculty/SaveScores/{id}
        [HttpPost]
        [ValidateAntiForgeryToken]
        public ActionResult SaveScores(string id)
        {
            var facultyId = CurrentFacultyId();
            if (CourseService.GetDetail(id, facultyId, null) == null) return HttpNotFound();

            List<string> errors;
            if (!CourseService.SaveScores(id, facultyId, key => Request.Form[key], out errors))
            {
                // Show the page again with what was typed and the problems, nothing was saved.
                var model = CourseService.GetDetail(id, facultyId, key => Request.Form[key], Request.Form["tab"]);
                if (model == null) return HttpNotFound();
                model.Errors = errors;
                ViewBag.Appeals = LoadAppeals(facultyId, model.CourseId);
                return View("Course", model);
            }

            TempData["Message"] = "Scores saved.";
            return RedirectToAction("Course", new { id = id, tab = CourseService.NormalizeTab(Request.Form["tab"]) });
        }

        // ---------- Individual assessment score entry ----------
        public ActionResult Assessment(string id, string category, string assessment)
        {
            var facultyId = CurrentFacultyId();
            var model = CourseService.GetAssessmentScores(id, facultyId, category, assessment);
            if (model == null) return HttpNotFound();

            ViewBag.Appeals = LoadAppeals(facultyId, model.CourseId);
            return View(model);
        }

        [HttpPost]
        [ValidateAntiForgeryToken]
        public ActionResult SaveAssessment(string id, string category, string assessment)
        {
            List<string> errors;
            if (!CourseService.SaveAssessmentScores(id, CurrentFacultyId(), category, assessment, key => Request.Form[key], out errors))
            {
                var model = CourseService.GetAssessmentScores(id, CurrentFacultyId(), category, assessment);
                if (model == null) return HttpNotFound();
                model.Errors = errors;

                // Show what was typed again (name, highest possible score and the score boxes).
                var typedName = Request.Form[CourseService.AssessmentNameField];
                var typedMax = Request.Form[CourseService.AssessmentMaxField];
                if (typedName != null) model.EditName = typedName;
                if (typedMax != null) model.EditMax = typedMax;
                foreach (var row in model.Rows)
                {
                    var typed = Request.Form[CourseService.AssessmentFieldName(row.StudentId)];
                    if (typed != null) row.Score = typed;
                }
                ViewBag.Appeals = LoadAppeals(CurrentFacultyId(), model.CourseId);
                return View("Assessment", model);
            }
            TempData["Message"] = "Assessment scores saved.";
            return RedirectToAction("Course", new { id = id, tab = CourseService.TabOfCategory(id, CurrentFacultyId(), category) });
        }

        [HttpPost]
        [ValidateAntiForgeryToken]
        public ActionResult AddAssessment(string id, string category, string name, string maxScore)
        {
            var facultyId = CurrentFacultyId();
            string error;
            var watch = System.Diagnostics.Stopwatch.StartNew();
            try
            {
                if (!CourseService.AddAssessment(id, facultyId, category, name, maxScore, out error)) TempData["Error"] = error;
                else TempData["Message"] = "Column added to " + category + ". Enter its highest possible score and the scores in the class record.";
                return RedirectToAction("Course", new { id = id, tab = CourseService.TabOfCategory(id, facultyId, category) });
            }
            catch (Exception ex)
            {
                // Show the real reason on the course page (and in the Output window) instead of a long wait and a blank error.
                System.Diagnostics.Trace.TraceError("AddAssessment failed after " + watch.ElapsedMilliseconds + " ms: " + ex);
                TempData["Error"] = "The column could not be added (" + ex.GetType().Name + " after " + (watch.ElapsedMilliseconds / 1000.0).ToString("0.0") + " s): " + ex.Message;
                return RedirectToAction("Course", new { id = id });
            }
        }

        [HttpPost]
        [ValidateAntiForgeryToken]
        public ActionResult RemoveAssessment(string id, string category, string assessment)
        {
            var facultyId = CurrentFacultyId();
            if (!CourseService.RemoveAssessment(id, facultyId, category, assessment)) TempData["Error"] = "The column could not be removed. Each category must keep at least one column.";
            else TempData["Message"] = "Column removed along with its scores.";
            return RedirectToAction("Course", new { id = id, tab = CourseService.TabOfCategory(id, facultyId, category) });
        }

        // ---------- Grade appeals (review) ----------

        // GET: /Faculty/AppealPicture/{appealId}?pictureId=...  (only the instructor of the appeal's course gets it)
        public ActionResult AppealPicture(string id, string pictureId)
        {
            var picture = AppealService.OpenPictureForFaculty(CurrentFacultyId(), id, pictureId);
            if (picture == null) return HttpNotFound();

            Response.Headers["X-Content-Type-Options"] = "nosniff";
            Response.Cache.SetCacheability(System.Web.HttpCacheability.Private);
            return File(picture.Bytes, picture.ContentType);
        }

        // POST: /Faculty/ApproveAppeal/{appealId}
        // back = "assessment" returns to the single assessment page; anything else returns to the class record.
        [HttpPost]
        [ValidateAntiForgeryToken]
        public ActionResult ApproveAppeal(string id, string finalScore, string reply, string back)
        {
            var facultyId = CurrentFacultyId();
            var result = AppealService.Approve(facultyId, id, finalScore, reply);
            return AfterDecision(facultyId, id, result, back, finalScore, reply);
        }

        // POST: /Faculty/RejectAppeal/{appealId}
        [HttpPost]
        [ValidateAntiForgeryToken]
        public ActionResult RejectAppeal(string id, string reply, string finalScore, string back)
        {
            var facultyId = CurrentFacultyId();
            var result = AppealService.Reject(facultyId, id, reply);
            return AfterDecision(facultyId, id, result, back, finalScore, reply);
        }

        /// <summary>
        /// Back to the page the decision was made on. On success the alert button is gone after the reload; on a
        /// problem the same review window opens again with the message and what was typed.
        /// </summary>
        private ActionResult AfterDecision(string facultyId, string appealId, AppealDecisionResult result, string back, string typedScore, string typedReply)
        {
            if (result.Appeal == null)
            {
                // Not theirs or not found: tell nothing more. A database problem goes back to the course list.
                if (!string.IsNullOrEmpty(result.Message) && result.Message != "That appeal was not found.")
                {
                    TempData["Error"] = result.Message;
                    return RedirectToAction("Index");
                }
                return HttpNotFound();
            }

            var appeal = result.Appeal;
            if (result.Ok)
            {
                TempData["Message"] = result.Message;
            }
            else
            {
                TempData["AppealOpen"] = appealId;
                TempData["AppealError"] = result.Message;
                TempData["AppealTypedScore"] = typedScore;
                TempData["AppealTypedReply"] = typedReply;
            }

            if (back == "assessment")
            {
                // Only when the assessment still exists; otherwise fall back to the class record.
                if (CourseService.GetAssessmentScores(appeal.CourseId, facultyId, appeal.Category, appeal.AssessmentId) != null)
                    return RedirectToAction("Assessment", new { id = appeal.CourseId, category = appeal.Category, assessment = appeal.AssessmentId });
            }

            return RedirectToAction("Course", new { id = appeal.CourseId, tab = CourseService.TabOfCategory(appeal.CourseId, facultyId, appeal.Category) });
        }

        /// <summary>The course's pending appeals, plus the window to reopen after a failed decision.</summary>
        private FacultyAppealsViewModel LoadAppeals(string facultyId, string courseId)
        {
            var appeals = AppealService.PendingForFaculty(facultyId, courseId);
            var open = TempData["AppealOpen"] as string;
            if (!string.IsNullOrEmpty(open) && appeals.Pending.Any(a => a.Id == open))
            {
                appeals.OpenAppealId = open;
                appeals.OpenError = TempData["AppealError"] as string;
                appeals.TypedScore = TempData["AppealTypedScore"] as string;
                appeals.TypedReply = TempData["AppealTypedReply"] as string;
            }
            else if (!string.IsNullOrEmpty(open))
            {
                // The appeal is no longer pending (decided elsewhere): show the problem as a page message instead.
                var error = TempData["AppealError"] as string;
                if (!string.IsNullOrEmpty(error)) TempData["Error"] = error;
            }
            return appeals;
        }

        // ---------- Enrollment ----------

        // GET: /Faculty/Enroll/{id}
        public ActionResult Enroll(string id)
        {
            var model = CourseService.GetEnrollment(id, CurrentFacultyId());
            if (model == null) return HttpNotFound();

            // Official classes have a read-only roster; students are not added or removed by hand.
            if (true.Equals(ViewData["IsOfficialClass"])) return RedirectToAction("Roster", new { id = id });

            return View(model);
        }

        // POST: /Faculty/EnrollStudents/{id}
        [HttpPost]
        [ValidateAntiForgeryToken]
        public ActionResult EnrollStudents(string id)
        {
            var facultyId = CurrentFacultyId();
            if (CourseService.GetEnrollment(id, facultyId) == null) return HttpNotFound();

            var chosen = Request.Form.GetValues("studentIds") ?? new string[0];

            string error;
            var added = CourseService.Enroll(id, facultyId, chosen, out error);
            if (added == 0) TempData["Error"] = error;
            else TempData["Message"] = added == 1 ? "1 student enrolled." : added + " students enrolled.";

            return RedirectToAction("Enroll", new { id = id });
        }

        // POST: /Faculty/Unenroll/{id}
        [HttpPost]
        [ValidateAntiForgeryToken]
        public ActionResult Unenroll(string id, string studentId)
        {
            var facultyId = CurrentFacultyId();
            if (CourseService.GetEnrollment(id, facultyId) == null) return HttpNotFound();

            var removed = CourseService.Unenroll(id, facultyId, studentId);
            if (removed == null) TempData["Error"] = "That student is not enrolled in this course.";
            else TempData["Message"] = removed + " was removed from the course along with their scores.";

            return RedirectToAction("Enroll", new { id = id });
        }

        // POST: /Faculty/UnenrollStudents/{id}
        [HttpPost]
        [ValidateAntiForgeryToken]
        public ActionResult UnenrollStudents(string id)
        {
            var facultyId = CurrentFacultyId();
            if (CourseService.GetEnrollment(id, facultyId) == null) return HttpNotFound();

            var chosen = (Request.Form.GetValues("studentIds") ?? new string[0]).Distinct().ToList();
            var removed = 0;
            foreach (var studentId in chosen)
            {
                if (CourseService.Unenroll(id, facultyId, studentId) != null) removed++;
            }

            if (removed == 0) TempData["Error"] = "Choose at least one enrolled student to remove.";
            else TempData["Message"] = removed == 1 ? "1 student was removed from the course along with their scores." : removed + " students were removed from the course along with their scores.";

            return RedirectToAction("Enroll", new { id = id });
        }

        // ---------- Categories and weights ----------

        // GET: /Faculty/Categories/{id}
        public ActionResult Categories(string id)
        {
            var model = CourseService.GetCategories(id, CurrentFacultyId());
            if (model == null) return HttpNotFound();

            return View(model);
        }

        // POST: /Faculty/Categories/{id}
        [HttpPost]
        [ValidateAntiForgeryToken]
        public ActionResult Categories(string id, FormCollection form)
        {
            var facultyId = CurrentFacultyId();
            if (CourseService.GetCategories(id, facultyId) == null) return HttpNotFound();

            var originals = form.GetValues("originals") ?? new string[0];
            var names = form.GetValues("names") ?? new string[0];
            var periods = form.GetValues("periods") ?? new string[0];
            var weights = form.GetValues("weights") ?? new string[0];
            var groups = form.GetValues("groups") ?? new string[0];

            List<string> errors;
            if (!CourseService.SaveCategories(id, facultyId, originals, names, periods, weights, groups, out errors))
            {
                var model = CourseService.EchoCategories(id, facultyId, originals, names, periods, weights, groups, errors);
                if (model == null) return HttpNotFound();
                return View(model);
            }

            TempData["Message"] = "Grading categories saved.";
            return RedirectToAction("Course", new { id = id });
        }

        // ---------- helpers ----------

        // Before a page is shown: bring official rosters up to date, and note which kind of class it is
        // (the shared toolbar shows Students for older courses and Roster for official classes).
        protected override void OnActionExecuting(ActionExecutingContext filterContext)
        {
            base.OnActionExecuting(filterContext);

            var action = filterContext.ActionDescriptor.ActionName;
            var isPage = action == "Index" || action == "Course" || action == "Assessment" || action == "Analytics"
                      || action == "ExportCsv" || action == "Enroll" || action == "Categories" || action == "Roster";
            if (!isPage || filterContext.HttpContext.Request.HttpMethod != "GET") return;

            try
            {
                var facultyId = CurrentFacultyId();
                if (facultyId == null) return;
                ClassService.SyncFacultyRosters(facultyId);

                var id = filterContext.RouteData.Values["id"] as string;
                if (string.IsNullOrEmpty(id)) return;
                var course = new MongoDbContext().Courses.Find(c => c.Id == id && c.FacultyId == facultyId).FirstOrDefault();
                if (course != null) ViewData["IsOfficialClass"] = course.IsOfficial();
            }
            catch (Exception ex) when (ex is MongoException || ex is TimeoutException)
            {
                // The page still opens with the roster as last saved.
                System.Diagnostics.Trace.TraceWarning("Roster sync failed: " + ex.Message);
            }
        }

        /// <summary>Id of the signed-in faculty member (looked up by sign-in name, like the rest of the app).</summary>
        private string CurrentFacultyId()
        {
            try
            {
                var db = new MongoDbContext();
                var identityName = User.Identity.Name.ToLower();
                var me = db.Users.Find(u => u.StudentNo.ToLower() == identityName || u.Email.ToLower() == identityName).FirstOrDefault();
                return me == null ? null : me.Id;
            }
            catch (Exception)
            {
                return null;
            }
        }
    }
}
