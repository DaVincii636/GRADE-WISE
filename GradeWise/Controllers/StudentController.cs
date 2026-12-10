using System;
using System.Collections.Generic;
using System.Web;
using System.Web.Mvc;
using GradeWise.Data;
using GradeWise.Models;
using GradeWise.Services;
using MongoDB.Driver;

namespace GradeWise.Controllers
{
    /// <summary>
    /// Student dashboard. A student only ever sees their own scores: the id comes from the
    /// signed-in account, never from the address, and the course must be one they are enrolled in.
    /// </summary>
    [Authorize(Roles = Roles.Student)]
    public class StudentController : Controller
    {
        // GET: /Student  or  /Student?id={courseId}
        public ActionResult Index(string id)
        {
            var me = CurrentStudentUser();
            if (me == null) return new HttpUnauthorizedResult();

            // Bring the class lists up to date with the Registrar first, so a newly enrolled subject shows up here.
            StudentService.SyncMyClasses(me.Id);

            var model = StudentService.GetCourseList(me.Id);
            model.StudentNo = me.StudentNo;
            return View(model);
        }

        // GET: /Student/Classes  (Enrolled subjects by term). The page reads ClassList below.
        public ActionResult Classes()
        {
            return View();
        }

        // GET: /Student/ClassList  (read by Scripts/student-classes.js, answers JSON)
        // Only ever this student's own enrollment: the id comes from the signed-in account, never from the address.
        public ActionResult ClassList()
        {
            var me = CurrentStudentUser();
            if (me == null) return new HttpUnauthorizedResult();

            return Json(StudentService.GetEnrolledSubjects(me.Id), JsonRequestBehavior.AllowGet);
        }

        // GET: /Student/Course/{courseId}  (one course: scores, progress history and class comparison)
        public ActionResult Course(string id)
        {
            var me = CurrentStudentUser();
            if (me == null) return new HttpUnauthorizedResult();
            if (string.IsNullOrEmpty(id)) return RedirectToAction("Index");

            var model = StudentService.GetDashboard(me.Id, id, me);
            if (!model.HasCourse) return RedirectToAction("Index");

            // The appeal button, its two windows and the My appeals panel (only this student's own appeals).
            ViewBag.AppealPanel = AppealService.BuildPanel(me.Id, model.SelectedId);
            return View(model);
        }

        // POST: /Student/SubmitAppeal  (sent by Scripts/appeal.js, answers JSON)
        // The student comes from the signed-in account. Every rule is checked again in AppealService.
        [HttpPost]
        [ValidateAntiForgeryToken]
        public ActionResult SubmitAppeal(string courseId, string category, string assessmentId, string title, string explanation, string claimedScore)
        {
            var me = CurrentStudentUser();
            if (me == null) return new HttpUnauthorizedResult();

            var pictures = new List<HttpPostedFileBase>();
            for (var i = 0; i < Request.Files.Count; i++)
            {
                if (!string.Equals(Request.Files.AllKeys[i], "pictures", StringComparison.OrdinalIgnoreCase)) continue;
                var file = Request.Files[i];
                if (file != null && !string.IsNullOrEmpty(file.FileName)) pictures.Add(file);
            }

            var result = AppealService.Submit(me.Id, courseId, category, assessmentId, title, explanation, claimedScore, pictures);
            return Json(new { ok = result.Ok, message = result.Message, errors = result.Errors });
        }

        // GET: /Student/AppealPicture/{appealId}?pictureId=...  (only the student who sent the appeal gets the picture)
        public ActionResult AppealPicture(string id, string pictureId)
        {
            var me = CurrentStudentUser();
            if (me == null) return new HttpUnauthorizedResult();

            var picture = AppealService.OpenPicture(me.Id, id, pictureId);
            if (picture == null) return HttpNotFound();

            Response.Headers["X-Content-Type-Options"] = "nosniff";
            return File(picture.Bytes, picture.ContentType);
        }

        // GET: /Student/Summary  or  /Student/Summary/{courseId}  (printable page)
        public ActionResult Summary(string id)
        {
            var me = CurrentStudentUser();
            if (me == null) return new HttpUnauthorizedResult();

            return View(StudentService.GetDashboard(me.Id, id, me));
        }

        // GET: /Student/WhatIf  or  /Student/WhatIf/{courseId}
        public ActionResult WhatIf(string id)
        {
            var me = CurrentStudentUser();
            if (me == null) return new HttpUnauthorizedResult();

            var model = StudentService.GetWhatIf(me.Id, id);
            model.StudentNo = me.StudentNo;
            return View(model);
        }

        // ---------- helpers ----------

        private User CurrentStudentUser()
        {
            // Global.asax already found the signed-in account for this request.
            var cached = HttpContext.Items["gw.user"] as User;
            if (cached != null) return cached;

            try
            {
                var db = new MongoDbContext();
                var identityName = User.Identity.Name.ToLower();
                return db.Users.Find(u => u.StudentNo.ToLower() == identityName || u.Email.ToLower() == identityName).FirstOrDefault();
            }
            catch (Exception)
            {
                return null;
            }
        }
    }
}