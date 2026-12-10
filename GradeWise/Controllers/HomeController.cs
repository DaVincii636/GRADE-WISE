using System.Web.Mvc;
using GradeWise.Models;

namespace GradeWise.Controllers
{
    /// <summary>The default route: visitors get the landing page, signed-in users go to their dashboard.</summary>
    public class HomeController : Controller
    {
        public ActionResult Index()
        {
            if (!User.Identity.IsAuthenticated)
            {
                return View("Landing");
            }

            var role = User.IsInRole(Roles.Administrator) ? Roles.Administrator
                     : User.IsInRole(Roles.Faculty) ? Roles.Faculty
                     : Roles.Student;

            return RedirectToAction("Index", AccountController.DashboardController(role));
        }
    }
}
