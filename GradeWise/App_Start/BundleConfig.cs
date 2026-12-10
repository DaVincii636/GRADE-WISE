using System.Web;
using System.Web.Optimization;

namespace GradeWise
{
    public class BundleConfig
    {
        // For more information on bundling, visit https://go.microsoft.com/fwlink/?LinkId=301862
        public static void RegisterBundles(BundleCollection bundles)
        {
            bundles.Add(new ScriptBundle("~/bundles/jquery").Include(
                        "~/Scripts/jquery-{version}.js"));

            bundles.Add(new ScriptBundle("~/bundles/jqueryval").Include(
                        "~/Scripts/jquery.validate*"));

            // Use the development version of Modernizr to develop with and learn from. Then, when you're
            // ready for production, use the build tool at https://modernizr.com to pick only the tests you need.
            bundles.Add(new ScriptBundle("~/bundles/modernizr").Include(
                        "~/Scripts/modernizr-*"));

            bundles.Add(new Bundle("~/bundles/bootstrap").Include(
                      "~/Scripts/bootstrap.js"));

            // Shared modal dialogs (GW.confirm, GW.alert, GW.modal, data-confirm).
            bundles.Add(new ScriptBundle("~/bundles/gwmodal").Include(
                      "~/Scripts/gw-modal.js"));

            // One hover tooltip for the whole system (turns title="..." into the dark gw-tip style).
            bundles.Add(new ScriptBundle("~/bundles/gwtooltip").Include(
                      "~/Scripts/gw-tooltip.js"));

            // Student notification bell (loaded only for students).
            bundles.Add(new ScriptBundle("~/bundles/gwnotifications").Include(
                      "~/Scripts/gw-notifications.js"));

            bundles.Add(new StyleBundle("~/Content/css").Include(
                      "~/Content/bootstrap.css"));
        }
    }
}
