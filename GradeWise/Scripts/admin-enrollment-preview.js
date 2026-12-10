/// <reference path="gw-globals.d.ts" />
// PREVIEW ONLY - Admin > Enrollment with sample data. Loaded only when the page is opened with ?preview=1
// (Views/Admin/Enrollment.cshtml). It answers the page's own endpoint addresses (Docs/Registrar-API.md, sections 6 and 7)
// from the sample data below, in this browser tab only: nothing is sent to the server and nothing is saved; reloading
// starts over. Every sample record is labelled as sample. Remove this file and the two lines that load it once the
// backend endpoints exist, or keep it for demonstrations.

(function () {
    "use strict";

    var page = document.getElementById("gw-enrollment");
    if (!(page instanceof HTMLElement)) { return; }
    var root = page;

    // ---------- a clear label at the top of the page ----------
    var banner = document.createElement("div");
    banner.className = "gw-alert gw-alert-warn gw-renr-preview";
    banner.setAttribute("role", "status");
    var strong = document.createElement("strong");
    strong.textContent = "Preview with sample data. ";
    banner.appendChild(strong);
    banner.appendChild(document.createTextNode(
        "The students, sections and subjects below are made up. Nothing here is read from or saved to the database; reloading the page starts over. Open the page without ?preview=1 for the real (not yet connected) page."));
    var title = root.querySelector(".gw-page-sub");
    if (title && title.parentNode) { title.parentNode.insertBefore(banner, title.nextSibling); }

    // ---------- sample data ----------
    /** @typedef {{ id: string, name: string, isCurrent: boolean, isOpen: boolean }} T */
    /** @typedef {{ id: string, termId: string, name: string, programCode: string, yearLevel: number, capacity: number }} Sec */
    /** @typedef {{ id: string, code: string, title: string, units: number }} Sub */
    /** @typedef {{ id: string, studentNo: string, name: string, programCode: string, yearLevel: number }} Stu */
    /**
     * @typedef {{ id: string, studentId: string, termId: string, subjectId: string, sectionId: string, status: string,
     *             enrolledAt: string, droppedAt: string, dropReason: string }} Enr
     */
    /** @type {T[]} */
    var TERMS = [
        { id: "pt1", name: "Sample Term A (ended)", isCurrent: false, isOpen: false },
        { id: "pt2", name: "Sample Term B", isCurrent: true, isOpen: true }
    ];
    /** @type {Sec[]} */
    var SECTIONS = [
        { id: "ps1", termId: "pt2", name: "SAMPLE-3A", programCode: "SMPL", yearLevel: 3, capacity: 40 },
        { id: "ps2", termId: "pt2", name: "SAMPLE-3B", programCode: "SMPL", yearLevel: 3, capacity: 40 },
        { id: "ps3", termId: "pt2", name: "SAMPLE-2A", programCode: "SMPL", yearLevel: 2, capacity: 2 },
        { id: "ps4", termId: "pt1", name: "SAMPLE-2A", programCode: "SMPL", yearLevel: 2, capacity: 40 }
    ];
    /** @type {Sub[]} */
    var SUBJECTS = [
        { id: "pb1", code: "SAMP101", title: "Sample Subject One", units: 3 },
        { id: "pb2", code: "SAMP102", title: "Sample Subject Two", units: 3 },
        { id: "pb3", code: "SAMP103", title: "Sample Subject Three", units: 2 },
        { id: "pb4", code: "SAMP104", title: "Sample Lab", units: 1.5 }
    ];
    /** @type {Stu[]} */
    var STUDENTS = [
        { id: "pu1", studentNo: "00-0001", name: "Sample, Student One", programCode: "SMPL", yearLevel: 3 },
        { id: "pu2", studentNo: "00-0002", name: "Sample, Student Two", programCode: "SMPL", yearLevel: 3 },
        { id: "pu3", studentNo: "00-0003", name: "Sample, Student Three (no program yet)", programCode: "", yearLevel: 0 }
    ];
    /** class offerings that faculty "created": section + subject -> professor */
    /** @type {Record<string, string>} */
    var CLASSES = { "ps1:pb1": "Sample Professor A", "ps2:pb2": "Sample Professor B", "ps3:pb1": "Sample Professor C" };
    /** @type {Record<string, { status: string, sectionId: string }>} studentId:termId -> status */
    var STATUS = { "pu1:pt2": { status: "Regular", sectionId: "ps1" }, "pu2:pt2": { status: "Irregular", sectionId: "" } };
    /** @type {Enr[]} */
    var ENR = [
        { id: "pe1", studentId: "pu1", termId: "pt2", subjectId: "pb1", sectionId: "ps1", status: "Enrolled", enrolledAt: "2026-12-01T02:00:00Z", droppedAt: "", dropReason: "" },
        { id: "pe2", studentId: "pu1", termId: "pt2", subjectId: "pb2", sectionId: "ps1", status: "Enrolled", enrolledAt: "2026-12-01T02:05:00Z", droppedAt: "", dropReason: "" },
        { id: "pe3", studentId: "pu2", termId: "pt2", subjectId: "pb1", sectionId: "ps3", status: "Enrolled", enrolledAt: "2026-12-02T03:00:00Z", droppedAt: "", dropReason: "" },
        { id: "pe4", studentId: "pu2", termId: "pt2", subjectId: "pb2", sectionId: "ps2", status: "Dropped", enrolledAt: "2026-12-02T03:10:00Z", droppedAt: "2026-12-05T01:00:00Z", dropReason: "Sample reason" },
        { id: "pe5", studentId: "pu1", termId: "pt1", subjectId: "pb3", sectionId: "ps4", status: "Enrolled", enrolledAt: "2026-06-10T02:00:00Z", droppedAt: "", dropReason: "" }
    ];
    var nextId = 100;

    // ---------- helpers ----------
    /**
     * @template X
     * @param {X[]} list
     * @param {(x: X) => boolean} test
     * @returns {X | null}
     */
    function find(list, test) {
        for (var i = 0; i < list.length; i++) { if (test(list[i])) { return list[i]; } }
        return null;
    }
    /** @param {string} id */ function sectionOf(id) { return find(SECTIONS, function (s) { return s.id === id; }); }
    /** @param {string} id */ function subjectOf(id) { return find(SUBJECTS, function (s) { return s.id === id; }); }
    /** @param {string} id */ function studentOf(id) { return find(STUDENTS, function (s) { return s.id === id; }); }
    /** @param {string} id */ function termOf(id) { return find(TERMS, function (s) { return s.id === id; }); }
    /** @param {string} sectionId @param {string} subjectId */
    function seatsTaken(sectionId, subjectId) {
        return ENR.filter(function (e) { return e.status === "Enrolled" && e.sectionId === sectionId && e.subjectId === subjectId; }).length;
    }
    /** @param {Enr} e */
    function enrollmentJson(e) {
        var sec = sectionOf(e.sectionId), sub = subjectOf(e.subjectId);
        var faculty = CLASSES[e.sectionId + ":" + e.subjectId] || "";
        return {
            id: e.id, studentId: e.studentId, termId: e.termId, subjectId: e.subjectId,
            subjectCode: sub ? sub.code : "", subjectTitle: sub ? sub.title : "", units: sub ? sub.units : 0,
            sectionId: e.sectionId, sectionName: sec ? sec.name : "",
            classId: faculty ? "pc-" + e.sectionId + e.subjectId : null, facultyName: faculty || null,
            status: e.status, source: "Registrar", enrolledAt: e.enrolledAt, droppedAt: e.droppedAt || null, dropReason: e.dropReason || null
        };
    }
    /** @param {Stu} s @param {string} termId */
    function studentJson(s, termId) {
        var st = STATUS[s.id + ":" + termId];
        var sec = st && st.status === "Regular" ? sectionOf(st.sectionId) : null;
        return {
            id: s.id, studentNo: s.studentNo, name: s.name, programCode: s.programCode || null, yearLevel: s.yearLevel || null,
            status: st ? st.status : null, sectionId: sec ? sec.id : null, sectionName: sec ? sec.name : null,
            enrolledCount: ENR.filter(function (e) { return e.studentId === s.id && e.termId === termId && e.status === "Enrolled"; }).length
        };
    }
    /** @param {unknown} body @returns {Response} */
    function answer(body) {
        return new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json; charset=utf-8" } });
    }
    /** @param {string} message @param {Record<string, string>} errors */
    function refuse(message, errors) { return answer({ ok: false, message: message, errors: errors }); }

    // ---------- the endpoints (same addresses and answers as the contract) ----------
    /** @param {string} name */
    function urlOf(name) { return root.getAttribute(name) || "-not-on-this-page-"; }

    /**
     * @param {string} path
     * @param {URLSearchParams} q
     * @param {URLSearchParams | null} f  posted fields (null for GET)
     * @returns {Response | null}
     */
    function route(path, q, f) {
        var termId = q.get("termId") || (f ? f.get("termId") : "") || "";
        if (path === urlOf("data-terms-url")) { return answer({ terms: TERMS }); }
        if (path === urlOf("data-sections-url")) {
            return answer({ sections: SECTIONS.filter(function (s) { return s.termId === termId; }) });
        }
        if (path === urlOf("data-students-url")) {
            var words = (q.get("q") || "").toLowerCase().split(/\s+/).filter(Boolean);
            return answer({ students: STUDENTS.filter(function (s) {
                var hay = (s.studentNo + " " + s.name).toLowerCase();
                return words.every(function (w) { return hay.indexOf(w) !== -1; });
            }).map(function (s) { return studentJson(s, termId); }) });
        }
        if (path === urlOf("data-enrollments-url")) {
            var s1 = studentOf(q.get("studentId") || "");
            if (!s1) { return answer({ student: null, enrollments: [] }); }
            var s1id = s1.id;
            var st1 = STATUS[s1.id + ":" + termId];
            var sec1 = st1 && st1.status === "Regular" ? sectionOf(st1.sectionId) : null;
            return answer({
                student: studentJson(s1, termId),
                studentTerm: st1 ? { status: st1.status, sectionId: sec1 ? sec1.id : null, sectionName: sec1 ? sec1.name : null } : null,
                enrollments: ENR.filter(function (e) { return e.studentId === s1id && e.termId === termId; }).map(enrollmentJson)
            });
        }
        if (path === urlOf("data-subjects-url")) {
            var sid = q.get("studentId") || "";
            return answer({ subjects: SUBJECTS.map(function (sub) {
                var e = find(ENR, function (x) { return x.studentId === sid && x.termId === termId && x.subjectId === sub.id && x.status === "Enrolled"; });
                return { id: sub.id, code: sub.code, title: sub.title, units: sub.units, enrolled: e ? enrollmentJson(e) : null };
            }) });
        }
        if (path === urlOf("data-section-options-url")) {
            var st2 = STATUS[(q.get("studentId") || "") + ":" + termId];
            var subjectId = q.get("subjectId") || "";
            return answer({ sections: SECTIONS.filter(function (s) {
                return s.termId === termId && (!st2 || st2.status !== "Regular" || s.id === st2.sectionId);
            }).map(function (s) {
                var left = s.capacity - seatsTaken(s.id, subjectId);
                var faculty = CLASSES[s.id + ":" + subjectId];
                return { id: s.id, name: s.name, programCode: s.programCode, yearLevel: s.yearLevel, capacity: s.capacity, seatsLeft: left,
                         class: faculty ? { id: "pc", faculty: { id: "pf", name: faculty } } : null,
                         available: left > 0, reason: left > 0 ? "" : "Full (" + s.capacity + " of " + s.capacity + ")" };
            }) });
        }
        if (!f) { return null; }
        if (path === urlOf("data-status-url")) {
            var s3 = studentOf(f.get("studentId") || ""), kind = f.get("status") || "", secId = f.get("sectionId") || "";
            if (!s3) { return refuse("Not saved.", { studentId: "This student record could not be found or is disabled." }); }
            if (kind === "Regular") {
                var sec3 = sectionOf(secId);
                if (!s3.programCode || !s3.yearLevel) { return refuse("Not saved.", { studentId: "Set the program and year level of " + s3.studentNo + " on the Students page first." }); }
                if (!sec3 || sec3.termId !== termId) { return refuse("Not saved.", { sectionId: "Choose the section " + s3.studentNo + " follows this term." }); }
                if (sec3.programCode !== s3.programCode || sec3.yearLevel !== s3.yearLevel) { return refuse("Not saved.", { sectionId: s3.studentNo + " is " + s3.programCode + ", year " + s3.yearLevel + "; choose a matching section." }); }
                var s3id = s3.id;
                var outside = find(ENR, function (e) { return e.studentId === s3id && e.termId === termId && e.status === "Enrolled" && e.sectionId !== secId; });
                if (outside) {
                    var os = sectionOf(outside.sectionId), ob = subjectOf(outside.subjectId);
                    return refuse("Not saved.", { status: s3.studentNo + " is enrolled in " + (ob ? ob.code : "") + " in " + (os ? os.name : "") + ". Drop it or keep the student Irregular." });
                }
            }
            STATUS[s3.id + ":" + termId] = { status: kind, sectionId: kind === "Regular" ? secId : "" };
            return answer({ ok: true, message: s3.studentNo + " is " + kind + (kind === "Regular" ? " in " + (sectionOf(secId) || { name: "" }).name : "") + " for this term (preview, not saved)." });
        }
        if (path === urlOf("data-enroll-url")) {
            var s4 = studentOf(f.get("studentId") || ""), sub4 = subjectOf(f.get("subjectId") || ""), sec4 = sectionOf(f.get("sectionId") || "");
            var t4 = termOf(termId), st4 = s4 ? STATUS[s4.id + ":" + termId] : null;
            if (!s4) { return refuse("Not enrolled.", { studentId: "This student record could not be found or is disabled." }); }
            if (!t4 || !t4.isOpen) { return refuse("Not enrolled.", { termId: "Enrollment for this term is closed." }); }
            if (!st4) { return refuse("Not enrolled.", { studentId: "Set " + s4.studentNo + " as Regular or Irregular for this term first." }); }
            if (!sub4) { return refuse("Not enrolled.", { subjectId: "Choose a subject." }); }
            if (!sec4 || sec4.termId !== termId) { return refuse("Not enrolled.", { sectionId: "This section is not part of the selected term." }); }
            if (st4.status === "Regular" && sec4.id !== st4.sectionId) { return refuse("Not enrolled.", { sectionId: s4.studentNo + " is Regular in " + (sectionOf(st4.sectionId) || { name: "" }).name + " this term. Tag the student Irregular to use another section." }); }
            var s4id = s4.id, sub4id = sub4.id;
            var dup = find(ENR, function (e) { return e.studentId === s4id && e.termId === termId && e.subjectId === sub4id && e.status === "Enrolled"; });
            if (dup) { return refuse("Not enrolled.", { subjectId: s4.studentNo + " is already enrolled in " + sub4.code + " this term (" + (sectionOf(dup.sectionId) || { name: "" }).name + ")." }); }
            if (seatsTaken(sec4.id, sub4.id) >= sec4.capacity) { return refuse("Not enrolled.", { sectionId: sub4.code + " in " + sec4.name + " is full (" + sec4.capacity + " of " + sec4.capacity + ")." }); }
            ENR.push({ id: "pe" + (nextId++), studentId: s4.id, termId: termId, subjectId: sub4.id, sectionId: sec4.id, status: "Enrolled", enrolledAt: new Date().toISOString(), droppedAt: "", dropReason: "" });
            return answer({ ok: true, message: s4.studentNo + " is enrolled in " + sub4.code + " (" + sec4.name + ") (preview, not saved)." });
        }
        if (path === urlOf("data-drop-url")) {
            var e5 = find(ENR, function (e) { return e.id === (f.get("enrollmentId") || ""); });
            if (!e5) { return refuse("Not dropped.", { enrollmentId: "That enrollment no longer exists." }); }
            if (e5.status !== "Enrolled") { return refuse("Not dropped.", { enrollmentId: "This enrollment is already dropped." }); }
            var t5 = termOf(e5.termId);
            if (!t5 || !t5.isOpen) { return refuse("Not dropped.", { enrollmentId: "Enrollments of a past term cannot be changed." }); }
            e5.status = "Dropped";
            e5.droppedAt = new Date().toISOString();
            e5.dropReason = f.get("reason") || "";
            var sub5 = subjectOf(e5.subjectId);
            return answer({ ok: true, message: "Dropped from " + (sub5 ? sub5.code : "the subject") + ". Grades and history are kept (preview, not saved)." });
        }
        return null;
    }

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
        return new Promise(function (resolve) { window.setTimeout(function () { resolve(ready); }, 150); });   // feel like a network call
    }
    window.fetch = previewFetch;
})();
