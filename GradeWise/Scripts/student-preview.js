/// <reference path="gw-globals.d.ts" />
// PREVIEW ONLY - the Student Enrolled subjects page with sample data. Loaded only when the page is opened with
// ?preview=1. It answers the page's own endpoint address (Docs/Registrar-API.md, section 8.7) from the sample data
// below, in this browser tab only: nothing is sent to the server and nothing is saved. Every sample record is labelled
// as sample. "Open" on a sample subject shows a labelled notice instead of the real class page, which only opens real
// classes.

(function () {
    "use strict";

    var root = document.getElementById("gw-sclasses");
    if (!(root instanceof HTMLElement)) { return; }
    var page = root;

    var banner = document.createElement("div");
    banner.className = "gw-alert gw-alert-warn gw-renr-preview";
    banner.setAttribute("role", "status");
    var strong = document.createElement("strong");
    strong.textContent = "Preview with sample data. ";
    banner.appendChild(strong);
    banner.appendChild(document.createTextNode(
        "The subjects, sections and professors below are made up. Nothing here is read from the database, and their class pages cannot open. Open the page without ?preview=1 for the real (not yet connected) page."));
    var head = page.querySelector(".gw-page-head");
    if (head && head.parentNode) { head.parentNode.insertBefore(banner, head.nextSibling); }

    var DATA = {
        terms: [
            { id: "pt1", name: "Sample Term A", isCurrent: false, status: "Regular", sectionName: "SAMPLE-2A" },
            { id: "pt2", name: "Sample Term B", isCurrent: true, status: "Irregular", sectionName: null }
        ],
        classes: [
            { termId: "pt2", subjectCode: "SAMP101", subjectTitle: "Sample Subject One", units: 3, sectionName: "SAMPLE-3A", facultyName: "Sample Professor A", classId: "pc1" },
            { termId: "pt2", subjectCode: "SAMP102", subjectTitle: "Sample Subject Two", units: 3, sectionName: "SAMPLE-3B", facultyName: "Sample Professor B", classId: "pc2" },
            { termId: "pt2", subjectCode: "SAMP104", subjectTitle: "Sample Lab", units: 1.5, sectionName: "SAMPLE-2A", facultyName: null, classId: null },
            { termId: "pt1", subjectCode: "SAMP090", subjectTitle: "Sample Earlier Subject", units: 3, sectionName: "SAMPLE-2A", facultyName: "Sample Professor C", classId: "pc0" }
        ]
    };

    // ---------- links on sample classes (preview only) ----------
    // The real class page only opens the student's own real classes, so a click on a sample class shows a labelled
    // notice instead of leaving the preview. Links to real ids are never touched.
    var SAMPLE_IDS = DATA.classes.map(function (c) { return c.classId || ""; }).filter(Boolean);
    var coursePath = page.getAttribute("data-course-url") || "-not-on-this-page-";

    /** @param {HTMLAnchorElement} a */
    function isSampleLink(a) {
        if (a.origin !== window.location.origin || a.pathname.indexOf(coursePath + "/") !== 0) { return false; }
        return SAMPLE_IDS.indexOf(decodeURIComponent(a.pathname.slice(coursePath.length + 1))) !== -1;
    }

    document.addEventListener("click", function (e) {
        var a = e.target instanceof Element ? e.target.closest("a[href]") : null;
        if (!(a instanceof HTMLAnchorElement) || !isSampleLink(a)) { return; }
        e.preventDefault();
        var gw = window.GW;
        if (gw) {
            gw.alert({
                title: "Sample subject",
                paragraphs: [
                    [{ text: "This is a made-up subject from the preview, so its class page (scores and grade) cannot open." }],
                    [{ text: "Your real courses and grades are on My courses.", muted: true }]
                ],
                okText: "OK"
            });
        }
    }, true);

    new MutationObserver(function () {
        Array.prototype.forEach.call(page.querySelectorAll("a[href]"), function (/** @type {HTMLAnchorElement} */ a) {
            if (isSampleLink(a)) { a.title = "Sample subject: the class page opens only for your real subjects."; }
        });
    }).observe(page, { childList: true, subtree: true });

    var listUrl = page.getAttribute("data-list-url") || "-not-on-this-page-";
    var realFetch = window.fetch.bind(window);
    /**
     * @param {RequestInfo | URL} input
     * @param {RequestInit} [init]
     * @returns {Promise<Response>}
     */
    function previewFetch(input, init) {
        var url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, window.location.href);
        if (url.origin !== window.location.origin || url.pathname !== listUrl) { return realFetch(input, init); }
        var reply = new Response(JSON.stringify(DATA), { status: 200, headers: { "Content-Type": "application/json; charset=utf-8" } });
        return new Promise(function (resolve) { window.setTimeout(function () { resolve(reply); }, 150); });
    }
    window.fetch = previewFetch;
})();
