/// <reference path="gw-globals.d.ts" />
// PREVIEW ONLY - the Faculty My classes, Create class and Class roster pages with sample data. Loaded only when a page
// is opened with ?preview=1. It answers those pages' own endpoint addresses (Docs/Registrar-API.md, section 8.6) from
// the sample data below, in this browser tab only: nothing is sent to the server and nothing is saved; reloading starts
// over. Every sample record is labelled as sample. Links that would open a real class page (scores, Students,
// Categories, Analytics...) for a sample class show a labelled notice instead, since those pages only open real classes.
// Remove this file and the lines that load it once the backend endpoints exist, or keep it for demos.

(function () {
    "use strict";

    var root = document.getElementById("gw-fclasses") || document.getElementById("gw-fcreate") || document.getElementById("gw-froster");
    if (!(root instanceof HTMLElement)) { return; }
    var page = root;

    // ---------- a clear label at the top of the page ----------
    var banner = document.createElement("div");
    banner.className = "gw-alert gw-alert-warn gw-renr-preview";
    banner.setAttribute("role", "status");
    var strong = document.createElement("strong");
    strong.textContent = "Preview with sample data. ";
    banner.appendChild(strong);
    banner.appendChild(document.createTextNode(
        "The classes, sections, subjects and students below are made up. Nothing here is read from or saved to the database; reloading the page starts over. Class pages (scores, Students, Analytics) open only for real classes. Open the page without ?preview=1 for the real (not yet connected) page."));
    var sub = page.querySelector(".gw-page-sub");
    if (sub && sub.parentNode) {
        var head = sub.closest(".gw-page-head");
        var at = head || sub;
        if (at.parentNode) { at.parentNode.insertBefore(banner, at.nextSibling); }
    }

    // ---------- sample data ----------
    var TERM = { id: "pt2", name: "Sample Term B", isCurrent: true };
    /** @type {{ code: string, name: string, yearLevels: number }[]} */
    var PROGRAMS = [{ code: "SMPL", name: "Sample Program", yearLevels: 4 }];
    /** @typedef {{ id: string, termId: string, name: string, programCode: string, yearLevel: number, capacity: number }} Sec */
    /** @type {Sec[]} */
    var SECTIONS = [
        { id: "ps1", termId: "pt2", name: "SAMPLE-3A", programCode: "SMPL", yearLevel: 3, capacity: 40 },
        { id: "ps2", termId: "pt2", name: "SAMPLE-3B", programCode: "SMPL", yearLevel: 3, capacity: 40 },
        { id: "ps3", termId: "pt2", name: "SAMPLE-2A", programCode: "SMPL", yearLevel: 2, capacity: 35 }
    ];
    /** authorized for this sample professor */
    var SUBJECTS = [
        { id: "pb1", code: "SAMP101", title: "Sample Subject One", units: 3 },
        { id: "pb3", code: "SAMP103", title: "Sample Subject Three", units: 2 }
    ];
    /** @typedef {{ id: string, termId: string, termName: string, sectionId: string, sectionName: string, subjectId: string, subjectCode: string, subjectTitle: string, units: number, capacity: number, isLegacy: boolean }} Cls */
    /** @type {Cls[]} */
    var CLASSES = [
        { id: "pc1", termId: "pt2", termName: "Sample Term B", sectionId: "ps1", sectionName: "SAMPLE-3A", subjectId: "pb1", subjectCode: "SAMP101", subjectTitle: "Sample Subject One", units: 3, capacity: 40, isLegacy: false },
        { id: "pc2", termId: "pt2", termName: "Sample Term B", sectionId: "ps3", sectionName: "SAMPLE-2A", subjectId: "pb3", subjectCode: "SAMP103", subjectTitle: "Sample Subject Three", units: 2, capacity: 35, isLegacy: false },
        { id: "pc9", termId: "pt1", termName: "Sample Term A", sectionId: "", sectionName: "", subjectId: "", subjectCode: "SAMPOLD", subjectTitle: "Sample Older Course", units: 0, capacity: 0, isLegacy: true }
    ];
    /** officially enrolled, waiting per section:subject (also before a class exists) */
    /** @typedef {{ studentNo: string, name: string, programCode: string, yearLevel: number, status: string, enrolledAt: string, sectionId: string, subjectId: string, dropped: string }} Row */
    /** @type {Row[]} */
    var ROWS = [
        { studentNo: "00-0001", name: "Sample, Student One", programCode: "SMPL", yearLevel: 3, status: "Regular", enrolledAt: "2026-12-01T02:00:00Z", sectionId: "ps1", subjectId: "pb1", dropped: "" },
        { studentNo: "00-0002", name: "Sample, Student Two", programCode: "SMPL", yearLevel: 3, status: "Irregular", enrolledAt: "2026-12-02T02:00:00Z", sectionId: "ps1", subjectId: "pb1", dropped: "" },
        { studentNo: "00-0004", name: "Sample, Student Four", programCode: "SMPL", yearLevel: 3, status: "Regular", enrolledAt: "2026-12-02T03:00:00Z", sectionId: "ps1", subjectId: "pb1", dropped: "2026-12-06T01:00:00Z" },
        { studentNo: "00-0005", name: "Sample, Student Five", programCode: "SMPL", yearLevel: 3, status: "Regular", enrolledAt: "2026-12-03T02:00:00Z", sectionId: "ps2", subjectId: "pb1", dropped: "" },
        { studentNo: "00-0006", name: "Sample, Student Six", programCode: "SMPL", yearLevel: 3, status: "Regular", enrolledAt: "2026-12-03T02:10:00Z", sectionId: "ps2", subjectId: "pb1", dropped: "" }
    ];
    var nextId = 10;

    /**
     * @param {string} sectionId
     * @param {string} subjectId
     * @param {boolean} dropped
     */
    function rowsOf(sectionId, subjectId, dropped) {
        return ROWS.filter(function (r) { return r.sectionId === sectionId && r.subjectId === subjectId && !!r.dropped === dropped; });
    }

    /** @param {Cls} c */
    function classJson(c) {
        return {
            id: c.id, termId: c.termId, termName: c.termName, sectionId: c.sectionId || null, sectionName: c.sectionName || null,
            programCode: c.isLegacy ? null : "SMPL", yearLevel: c.isLegacy ? null : (c.sectionId === "ps3" ? 2 : 3),
            subjectId: c.subjectId || null, subjectCode: c.subjectCode, subjectTitle: c.subjectTitle, units: c.units,
            faculty: { id: "pf", name: "Sample Professor" }, capacity: c.capacity || null,
            enrolled: c.isLegacy ? 12 : rowsOf(c.sectionId, c.subjectId, false).length,
            dropped: c.isLegacy ? 0 : rowsOf(c.sectionId, c.subjectId, true).length,
            isLegacy: c.isLegacy
        };
    }

    /** @param {unknown} body */
    function answer(body) {
        return new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json; charset=utf-8" } });
    }

    /** @param {string} name */
    function urlOf(name) { return page.getAttribute(name) || "-not-on-this-page-"; }

    /**
     * @param {string} path
     * @param {URLSearchParams} q
     * @param {URLSearchParams | null} f
     * @returns {Response | null}
     */
    function route(path, q, f) {
        if (path === urlOf("data-list-url") && page.id === "gw-fclasses") {
            return answer({ currentTermId: TERM.id, classes: CLASSES.map(classJson) });
        }
        if (path === urlOf("data-options-url")) {
            return answer({
                terms: [TERM],
                programs: PROGRAMS,
                sections: SECTIONS.map(function (s) {
                    /** @type {Record<string, number>} */
                    var enrolled = {};
                    SUBJECTS.forEach(function (b) { enrolled[b.id] = rowsOf(s.id, b.id, false).length; });
                    return { id: s.id, termId: s.termId, name: s.name, programCode: s.programCode, yearLevel: s.yearLevel, capacity: s.capacity,
                        takenSubjectIds: CLASSES.filter(function (c) { return c.sectionId === s.id; }).map(function (c) { return c.subjectId; }),
                        enrolledBySubject: enrolled };
                }),
                subjects: SUBJECTS
            });
        }
        if (path === urlOf("data-roster-url") && page.id === "gw-froster") {
            var c = CLASSES.filter(function (x) { return x.id === q.get("id"); })[0];
            if (!c) { return answer({ found: false }); }
            return answer({
                found: true,
                class: classJson(c),
                students: c.isLegacy ? [] : rowsOf(c.sectionId, c.subjectId, false).map(function (r) {
                    return { studentNo: r.studentNo, name: r.name, programCode: r.programCode, yearLevel: r.yearLevel, status: r.status, enrolledAt: r.enrolledAt };
                }),
                dropped: c.isLegacy ? [] : rowsOf(c.sectionId, c.subjectId, true).map(function (r) { return { studentNo: r.studentNo, name: r.name, droppedAt: r.dropped }; })
            });
        }
        if (f && path === urlOf("data-save-url")) {
            var sec = SECTIONS.filter(function (s) { return s.id === f.get("sectionId"); })[0];
            var subj = SUBJECTS.filter(function (s) { return s.id === f.get("subjectId"); })[0];
            if (!subj) { return answer({ ok: false, message: "Not created.", errors: { subjectId: "You are not authorized to teach this subject. Ask the Registrar." } }); }
            if (f.get("termId") !== TERM.id) { return answer({ ok: false, message: "Not created.", errors: { termId: "Classes can only be created for the current or a future term." } }); }
            if (!sec || sec.programCode !== f.get("programCode") || String(sec.yearLevel) !== f.get("yearLevel")) {
                return answer({ ok: false, message: "Not created.", errors: { sectionId: "Choose a section of " + f.get("programCode") + ", " + f.get("yearLevel") + " year, in this term." } });
            }
            if (CLASSES.some(function (x) { return x.sectionId === sec.id && x.subjectId === subj.id && x.termId === TERM.id; })) {
                return answer({ ok: false, message: "Not created.", errors: { sectionId: sec.name + " already has an " + subj.code + " class this term." } });
            }
            var id = "pc" + (nextId++);
            CLASSES.push({ id: id, termId: TERM.id, termName: TERM.name, sectionId: sec.id, sectionName: sec.name, subjectId: subj.id, subjectCode: subj.code,
                subjectTitle: subj.title, units: subj.units, capacity: sec.capacity, isLegacy: false });
            var added = rowsOf(sec.id, subj.id, false).length;
            return answer({ ok: true, classId: id, rosterAdded: added,
                message: subj.code + " in " + sec.name + ", " + TERM.name + " was created. " + added + " officially enrolled " + (added === 1 ? "student was" : "students were") + " added to the roster (preview, not saved)." });
        }
        return null;
    }

    // ---------- links on sample classes (preview only) ----------
    // The real class pages (scores, Students, Categories, Analytics, Export, appeals) only open real classes: for a sample
    // id they answer 404 by design (the class is not the signed-in professor's). So a click on such a link shows a
    // labelled notice instead, and a Roster link keeps ?preview=1. Links to real ids are never touched.
    var SAMPLE_PAGES = /^\/Faculty\/(Course|Enroll|Categories|Analytics|ExportCsv|Assessment|Roster)\/([^\/?#]+)$/;

    /** @param {string} id */
    function isSample(id) { return CLASSES.some(function (c) { return c.id === id; }); }

    /** @param {HTMLAnchorElement} a */
    function sampleTarget(a) {
        if (a.origin !== window.location.origin) { return null; }
        var m = SAMPLE_PAGES.exec(a.pathname);
        return m && isSample(decodeURIComponent(m[2])) ? { action: m[1], id: decodeURIComponent(m[2]) } : null;
    }

    function markSampleLinks() {
        Array.prototype.forEach.call(document.querySelectorAll("a[href]"), function (/** @type {HTMLAnchorElement} */ a) {
            var t = sampleTarget(a);
            if (t && t.action !== "Roster" && !a.hasAttribute("data-preview-sample")) {
                a.setAttribute("data-preview-sample", "");
                a.title = "Sample class: this page opens only for your real classes.";
            }
        });
    }

    document.addEventListener("click", function (e) {
        var a = e.target instanceof Element ? e.target.closest("a[href]") : null;
        if (!(a instanceof HTMLAnchorElement)) { return; }
        var t = sampleTarget(a);
        if (!t) { return; }
        e.preventDefault();
        if (t.action === "Roster") {
            window.location.assign(a.pathname + "?preview=1");   // the sample roster, still in preview
            return;
        }
        var gw = window.GW;
        var what = t.action === "Course" ? "class page (scores and appeals)" : t.action === "Enroll" ? "Students page" : t.action + " page";
        if (gw) {
            gw.alert({
                title: "Sample class",
                paragraphs: [
                    [{ text: "This is a made-up class from the preview, so its " + what + " cannot open: real class pages only open your own classes." }],
                    [{ text: "Open My classes without ?preview=1 to work with your real classes. Scores, Students, Categories, Analytics and appeals work there as before.", muted: true }]
                ],
                okText: "OK"
            });
        }
    }, true);

    markSampleLinks();
    new MutationObserver(markSampleLinks).observe(page, { childList: true, subtree: true });

    var realFetch = window.fetch.bind(window);
    /**
     * @param {RequestInfo | URL} input
     * @param {RequestInit} [init]
     * @returns {Promise<Response>}
     */
    function previewFetch(input, init) {
        var url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, window.location.href);
        var body = init && init.body instanceof URLSearchParams ? init.body : null;
        var reply = url.origin === window.location.origin ? route(url.pathname, url.searchParams, body) : null;
        if (!reply) { return realFetch(input, init); }
        var ready = reply;
        return new Promise(function (resolve) { window.setTimeout(function () { resolve(ready); }, 150); });
    }
    window.fetch = previewFetch;
})();
