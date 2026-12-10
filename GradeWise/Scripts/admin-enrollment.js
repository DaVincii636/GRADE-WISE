/// <reference path="gw-globals.d.ts" />
// Admin > Enrollment (Views/Admin/Enrollment.cshtml): official enrollment by the Registrar (Docs/Registrar-API.md,
// section 7). Choose a term and a student; set the student's Regular / Irregular status for that term; enroll them in a
// subject and section (Student + Subject + Section + Term); drop an enrollment (grades and history are kept).
// There is no Pending / Accept / Reject step. Nothing is kept in the browser: "enrolled", "dropped" or "saved" is shown
// only after the server says so.

(function () {
    "use strict";

    var pageEl = document.getElementById("gw-enrollment");
    var gwApi = window.GW;
    if (!(pageEl instanceof HTMLElement) || !gwApi) { return; }
    var page = pageEl;
    var GW = gwApi;

    // ---------- helpers ----------
    /**
     * @template {Element} T
     * @param {ParentNode} scope
     * @param {string} selector
     * @param {{ new (): T, prototype: T }} type
     * @returns {T}
     */
    function req(scope, selector, type) {
        var el = scope.querySelector(selector);
        if (!(el instanceof type)) { throw new Error("Enrollment page: " + selector + " is missing."); }
        return el;
    }

    /**
     * @template {Element} T
     * @param {ParentNode} scope
     * @param {string} selector
     * @param {{ new (): T, prototype: T }} type
     * @returns {T[]}
     */
    function all(scope, selector, type) {
        /** @type {T[]} */
        var out = [];
        var found = scope.querySelectorAll(selector);
        for (var i = 0; i < found.length; i++) {
            var el = found[i];
            if (el instanceof type) { out.push(el); }
        }
        return out;
    }

    /**
     * @param {string} tag
     * @param {string} [className]
     * @param {string} [text]
     * @returns {HTMLElement}
     */
    function make(tag, className, text) {
        var el = document.createElement(tag);
        if (className) { el.className = className; }
        if (text !== undefined) { el.textContent = text; }
        return el;
    }

    /** @param {unknown} value */
    function str(value) {
        return typeof value === "string" ? value : typeof value === "number" ? String(value) : "";
    }

    /** @param {unknown} value */
    function num(value) {
        var n = parseFloat(str(value));
        return isNaN(n) ? 0 : n;
    }

    /**
     * @param {number} n
     * @param {string} one
     * @param {string} many
     */
    function plural(n, one, many) { return n === 1 ? one : many; }

    /** @param {string} s */
    function squash(s) { return s.toLowerCase().replace(/\s+/g, " ").trim(); }

    /** @param {number} n */
    function ordinal(n) {
        var tens = n % 100;
        if (tens >= 11 && tens <= 13) { return n + "th"; }
        switch (n % 10) {
            case 1: return n + "st";
            case 2: return n + "nd";
            case 3: return n + "rd";
            default: return n + "th";
        }
    }

    /** @param {number} n */
    function yearText(n) { return n ? ordinal(n) + " Year" : ""; }

    /** @param {number} units  3 -> "3", 1.5 -> "1.5" */
    function unitsText(units) { return String(Math.round(units * 10) / 10); }

    var DASH = String.fromCharCode(0x2014);
    var DOT = String.fromCharCode(0x00b7);
    var MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

    /** @param {string} iso  an ISO date from the server -> "Dec 10, 2026" ("" when missing or unreadable) */
    function dateText(iso) {
        if (!iso) { return ""; }
        var d = new Date(iso);
        if (isNaN(d.getTime())) { return ""; }
        return MONTHS[d.getMonth()] + " " + d.getDate() + ", " + d.getFullYear();
    }

    // ---------- server (same conventions as the other Admin pages) ----------
    var urls = {
        terms: page.getAttribute("data-terms-url") || "",
        students: page.getAttribute("data-students-url") || "",
        sections: page.getAttribute("data-sections-url") || "",
        status: page.getAttribute("data-status-url") || "",
        enrollments: page.getAttribute("data-enrollments-url") || "",
        subjects: page.getAttribute("data-subjects-url") || "",
        sectionOptions: page.getAttribute("data-section-options-url") || "",
        enroll: page.getAttribute("data-enroll-url") || "",
        drop: page.getAttribute("data-drop-url") || ""
    };
    var token = req(document, '#gw-renr-token input[name="__RequestVerificationToken"]', HTMLInputElement).value;

    /**
     * @param {string} base
     * @param {Record<string, string>} query
     */
    function withQuery(base, query) {
        if (!base) { return ""; }
        var parts = Object.keys(query).map(function (k) { return k + "=" + encodeURIComponent(query[k]); });
        return base + (base.indexOf("?") === -1 ? "?" : "&") + parts.join("&");
    }

    /** @typedef {{ kind: string, status: number }} ServerProblem */

    /**
     * @param {string} kind  notconnected | network | signedout | http | badresponse
     * @param {number} [status]
     * @returns {ServerProblem}
     */
    function problem(kind, status) { return { kind: kind, status: status || 0 }; }

    /** @param {unknown} err @returns {ServerProblem} */
    function asProblem(err) {
        if (err && typeof err === "object" && "kind" in err && "status" in err) {
            var kind = /** @type {{ kind: unknown }} */ (err).kind;
            var status = /** @type {{ status: unknown }} */ (err).status;
            return problem(typeof kind === "string" ? kind : "badresponse", typeof status === "number" ? status : 0);
        }
        return problem("badresponse");
    }

    /** @param {ServerProblem} p */
    function problemText(p) {
        switch (p.kind) {
            case "notconnected": return "Enrollment is not connected to the database yet.";
            case "network": return "The server could not be reached. Check your connection and try again.";
            case "signedout": return "Your session may have ended. Reload the page and sign in again.";
            case "http": return "The server had a problem (error " + p.status + "). Please try again.";
            default: return "The server sent an answer this page did not understand. Please try again.";
        }
    }

    /**
     * @param {string} url
     * @param {Record<string, string> | null} form  form fields to post (null = GET)
     * @returns {Promise<unknown>}
     */
    function callServer(url, form) {
        if (!url) { return Promise.reject(problem("notconnected")); }
        /** @type {RequestInit} */
        var init = {
            method: form ? "POST" : "GET",
            credentials: "same-origin",
            headers: { "Accept": "application/json", "X-Requested-With": "XMLHttpRequest" }
        };
        if (form) {
            var body = new URLSearchParams();
            body.append("__RequestVerificationToken", token);
            Object.keys(form).forEach(function (k) { body.append(k, form[k]); });
            init.body = body;
        }
        return fetch(url, init).then(function (res) {
            if (res.status === 404) { throw problem("notconnected", 404); }
            if (!res.ok) { throw problem("http", res.status); }
            var type = res.headers.get("content-type") || "";
            if (type.indexOf("json") === -1) { throw problem(res.redirected ? "signedout" : "badresponse", res.status); }
            return res.json().catch(function () { throw problem("badresponse", res.status); });
        }, function () {
            throw problem("network");
        });
    }

    /**
     * @param {unknown} obj
     * @param {string} key
     * @returns {unknown}
     */
    function prop(obj, key) {
        if (obj && typeof obj === "object" && key in obj) { return /** @type {Record<string, unknown>} */ (obj)[key]; }
        return undefined;
    }

    /**
     * @param {unknown} value
     * @returns {Record<string, string>}
     */
    function readErrors(value) {
        /** @type {Record<string, string>} */
        var out = {};
        if (value && typeof value === "object") {
            var obj = /** @type {Record<string, unknown>} */ (value);
            Object.keys(obj).forEach(function (k) {
                var msg = str(obj[k]);
                if (msg) { out[k] = msg; }
            });
        }
        return out;
    }

    /** @param {unknown} data  the first message of a refused post: errors first, then "message" */
    function refusal(data) {
        var errs = readErrors(prop(data, "errors"));
        var keys = Object.keys(errs);
        return keys.length ? errs[keys[0]] : (str(prop(data, "message")) || "The server did not accept this change.");
    }

    var connectionBanner = req(page, "[data-renr-connection]", HTMLElement);
    var notConnected = false;

    function showNotConnected() {
        notConnected = true;
        connectionBanner.textContent = "";
        connectionBanner.appendChild(make("strong", "", "Not connected to the server yet. "));
        connectionBanner.appendChild(document.createTextNode(
            "Students, enrollment records and sections cannot be loaded or changed until the server side of this page is ready. Nothing on this page has been saved."));
        connectionBanner.hidden = false;
    }

    // ================================================================
    // Data read from the server
    // ================================================================
    /** @typedef {{ id: string, name: string, isCurrent: boolean, isOpen: boolean }} Term */
    /**
     * @typedef {{ id: string, studentNo: string, name: string, programCode: string, yearLevel: number,
     *             status: string, sectionId: string, sectionName: string, enrolledCount: number }} Student
     */
    /**
     * @typedef {{ id: string, subjectId: string, subjectCode: string, subjectTitle: string, units: number,
     *             sectionId: string, sectionName: string, classId: string, facultyName: string, status: string,
     *             enrolledAt: string, droppedAt: string, dropReason: string, search: string }} Enrollment
     */
    /** @typedef {{ id: string, code: string, title: string, units: number, enrolled: Enrollment | null }} SubjectOption */
    /**
     * @typedef {{ id: string, name: string, programCode: string, yearLevel: number, capacity: number, seatsLeft: number,
     *             faculty: string, hasClass: boolean, available: boolean, reason: string }} SectionOption
     */
    /** @typedef {{ id: string, name: string, programCode: string, yearLevel: number }} Section */

    /** @param {unknown} raw @returns {Term | null} */
    function readTerm(raw) {
        var id = str(prop(raw, "id"));
        var name = str(prop(raw, "name")).trim();
        if (!id || !name) { return null; }
        return { id: id, name: name, isCurrent: prop(raw, "isCurrent") === true, isOpen: prop(raw, "isOpen") === true };
    }

    /** @param {unknown} raw @returns {Student | null} */
    function readStudent(raw) {
        var id = str(prop(raw, "id"));
        var no = str(prop(raw, "studentNo")).trim();
        if (!id || !no) { return null; }
        var status = str(prop(raw, "status"));
        return {
            id: id,
            studentNo: no,
            name: str(prop(raw, "name")).trim() || str(prop(raw, "fullName")).trim(),
            programCode: str(prop(raw, "programCode")).trim(),
            yearLevel: num(prop(raw, "yearLevel")),
            status: status === "Regular" || status === "Irregular" ? status : "",
            sectionId: str(prop(raw, "sectionId")),
            sectionName: str(prop(raw, "sectionName")).trim(),
            enrolledCount: num(prop(raw, "enrolledCount"))
        };
    }

    /** @param {unknown} raw @returns {Enrollment | null} */
    function readEnrollment(raw) {
        var id = str(prop(raw, "id"));
        var code = str(prop(raw, "subjectCode")).trim();
        if (!id || !code) { return null; }
        var title = str(prop(raw, "subjectTitle")).trim();
        var section = str(prop(raw, "sectionName")).trim();
        var faculty = str(prop(raw, "facultyName")).trim();
        return {
            id: id,
            subjectId: str(prop(raw, "subjectId")),
            subjectCode: code,
            subjectTitle: title,
            units: num(prop(raw, "units")),
            sectionId: str(prop(raw, "sectionId")),
            sectionName: section,
            classId: str(prop(raw, "classId")),
            facultyName: faculty,
            status: str(prop(raw, "status")) === "Dropped" ? "Dropped" : "Enrolled",
            enrolledAt: str(prop(raw, "enrolledAt")),
            droppedAt: str(prop(raw, "droppedAt")),
            dropReason: str(prop(raw, "dropReason")).trim(),
            search: (code + " " + title + " " + section + " " + faculty).toLowerCase()
        };
    }

    // ================================================================
    // State
    // ================================================================
    /** @type {Term[]} */
    var terms = [];
    /** @type {Term | null} */
    var term = null;
    /** @type {Student | null} the chosen student, as last read for the chosen term */
    var student = null;
    /** @type {Enrollment[]} */
    var enrollments = [];
    /** @type {SubjectOption[]} */
    var subjects = [];
    /** @type {Record<string, Section[]>} sections of each term, loaded when the status dialog needs them */
    var sectionsByTerm = {};

    function enrolledRows() { return enrollments.filter(function (e) { return e.status === "Enrolled"; }); }

    // ================================================================
    // Term and student search
    // ================================================================
    var termSelect = req(page, "#gw-renr-term", HTMLSelectElement);
    var termNote = req(page, "[data-renr-term-note]", HTMLElement);
    var findInput = req(page, "#gw-renr-find", HTMLInputElement);
    var results = req(page, "#gw-renr-results", HTMLElement);
    var findStatus = req(page, "#gw-renr-find-status", HTMLElement);
    var topError = req(page, '[data-renr-top-state="error"]', HTMLElement);
    var topTitle = req(page, "[data-renr-top-title]", HTMLElement);
    var topErrorText = req(page, "[data-renr-top-error]", HTMLElement);
    var mainStates = all(page, "[data-renr-main]", HTMLElement);
    var mainError = req(page, "[data-renr-main-error]", HTMLElement);

    /** @param {string} name  none | loading | error | student */
    function showMain(name) {
        mainStates.forEach(function (el) { el.hidden = el.getAttribute("data-renr-main") !== name; });
    }

    /** @param {Term} t */
    function termLabel(t) { return t.name + (t.isCurrent ? " (current)" : t.isOpen ? "" : " (ended)"); }

    function updateTermNote() {
        termNote.hidden = !term || term.isOpen;
        termNote.textContent = term && !term.isOpen ? "Enrollment for " + term.name + " is closed. Its records can be viewed but not changed." : "";
    }

    function loadTerms() {
        topError.hidden = true;
        termSelect.disabled = true;
        findInput.disabled = true;
        callServer(urls.terms, null).then(function (data) {
            var list = prop(data, "terms");
            if (!Array.isArray(list)) { throw problem("badresponse"); }
            /** @type {Term[]} */
            var read = [];
            list.forEach(function (raw) {
                var t = readTerm(raw);
                if (t) { read.push(t); }
            });
            terms = read;
            termSelect.textContent = "";
            if (!terms.length) {
                termSelect.appendChild(new Option("No terms yet", ""));
                topTitle.textContent = "No academic terms yet.";
                topErrorText.textContent = " Add a term on the Academic terms page first.";
                topError.hidden = false;
                return;
            }
            terms.forEach(function (t) { termSelect.appendChild(new Option(termLabel(t), t.id)); });
            term = terms.filter(function (t) { return t.isCurrent; })[0] || terms.filter(function (t) { return t.isOpen; })[0] || terms[0];
            termSelect.value = term.id;
            termSelect.disabled = false;
            findInput.disabled = false;
            updateTermNote();
        }).catch(function (err) {
            var p = asProblem(err);
            if (p.kind === "notconnected") { showNotConnected(); }
            termSelect.textContent = "";
            termSelect.appendChild(new Option("Terms not available", ""));
            topTitle.textContent = "The academic terms could not be loaded.";
            topErrorText.textContent = " " + problemText(p);
            topError.hidden = false;
        });
    }

    req(page, "[data-renr-retry]", HTMLButtonElement).addEventListener("click", loadTerms);

    termSelect.addEventListener("change", function () {
        var t = terms.filter(function (x) { return x.id === termSelect.value; })[0];
        if (!t) { return; }
        term = t;
        updateTermNote();
        closeResults();
        if (findInput.value !== pickedLabel) { searchSoon(); }
        if (student) { loadStudent(student.id); }
    });

    // ----- search: GET TermStudents?termId=&q= (a combobox with a listbox of matches) -----
    /** @type {Student[]} */
    var matches = [];
    var activeIndex = -1;
    var searchTimer = 0;
    var searchSeq = 0;
    /** what the box shows after a student was picked (not a search) */
    var pickedLabel = "";

    function closeResults() {
        results.hidden = true;
        results.textContent = "";
        findInput.setAttribute("aria-expanded", "false");
        findInput.removeAttribute("aria-activedescendant");
        activeIndex = -1;
    }

    /** @param {Student} s */
    function statusShort(s) {
        return s.status === "Regular" ? "Regular, " + (s.sectionName || "section not shown")
            : s.status === "Irregular" ? "Irregular" : "Status not set";
    }

    function renderResults() {
        results.textContent = "";
        matches.forEach(function (s, i) {
            var li = make("li", "gw-renr-result" + (i === activeIndex ? " gw-renr-result-active" : ""));
            li.id = "gw-renr-opt-" + i;
            li.setAttribute("role", "option");
            li.setAttribute("aria-selected", i === activeIndex ? "true" : "false");
            li.setAttribute("data-renr-pick", String(i));
            var top = make("span", "gw-renr-result-top");
            top.appendChild(make("code", "gw-acct-id", s.studentNo));
            top.appendChild(make("span", "gw-renr-result-name", " " + (s.name || DASH)));
            li.appendChild(top);
            var bits = [s.programCode ? s.programCode + (s.yearLevel ? " " + ordinal(s.yearLevel) + " year" : "") : "Program not set", statusShort(s)];
            if (s.enrolledCount) { bits.push(s.enrolledCount + " " + plural(s.enrolledCount, "subject", "subjects")); }
            li.appendChild(make("span", "gw-renr-result-meta", bits.join(" " + DOT + " ")));
            results.appendChild(li);
        });
        results.hidden = !matches.length;
        findInput.setAttribute("aria-expanded", matches.length ? "true" : "false");
        if (activeIndex >= 0) { findInput.setAttribute("aria-activedescendant", "gw-renr-opt-" + activeIndex); }
        else { findInput.removeAttribute("aria-activedescendant"); }
    }

    function searchSoon() {
        window.clearTimeout(searchTimer);
        searchTimer = window.setTimeout(runSearch, 250);
    }

    function runSearch() {
        var q = findInput.value.trim();
        if (pickedLabel && findInput.value === pickedLabel) {
            closeResults();
            findStatus.textContent = "";
            return;
        }
        if (!term) {
            closeResults();
            findStatus.textContent = "";
            return;
        }
        var seq = ++searchSeq;
        findStatus.textContent = "Searching\u2026";
        callServer(withQuery(urls.students, { termId: term.id, q: q }), null).then(function (data) {
            if (seq !== searchSeq) { return; }
            var list = prop(data, "students");
            if (!Array.isArray(list)) { throw problem("badresponse"); }
            /** @type {Student[]} */
            var read = [];
            list.forEach(function (raw) {
                var s = readStudent(raw);
                if (s && read.length < 50) { read.push(s); }
            });
            matches = read;
            activeIndex = read.length ? 0 : -1;
            renderResults();
            findStatus.textContent = read.length
                ? read.length + " " + plural(read.length, "student matches", "students match") + ". Use the arrow keys or click one."
                : (q ? "No student matches " + JSON.stringify(q) + "." : "There are no active students yet.");
        }).catch(function (err) {
            if (seq !== searchSeq) { return; }
            var p = asProblem(err);
            if (p.kind === "notconnected") { showNotConnected(); }
            closeResults();
            findStatus.textContent = "Students could not be searched. " + problemText(p);
        });
    }

    findInput.addEventListener("input", searchSoon);
    // clicking or tabbing into the box lists the students right away, no typing needed
    findInput.addEventListener("focus", function () { if (results.hidden && findInput.value !== pickedLabel) { searchSoon(); } });
    findInput.addEventListener("click", function () { if (results.hidden && findInput.value !== pickedLabel) { searchSoon(); } });
    findInput.addEventListener("keydown", function (e) {
        if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            if (!matches.length || results.hidden) { return; }
            e.preventDefault();
            activeIndex = (activeIndex + (e.key === "ArrowDown" ? 1 : -1) + matches.length) % matches.length;
            renderResults();
        } else if (e.key === "Enter") {
            if (!results.hidden && activeIndex >= 0 && matches[activeIndex]) {
                e.preventDefault();
                pick(matches[activeIndex]);
            }
        } else if (e.key === "Escape" && !results.hidden) {
            e.preventDefault();
            closeResults();
        }
    });
    results.addEventListener("mousedown", function (e) { e.preventDefault(); });   // keep focus in the box while clicking
    results.addEventListener("click", function (e) {
        var li = e.target instanceof Element ? e.target.closest("[data-renr-pick]") : null;
        if (!li) { return; }
        var s = matches[parseInt(li.getAttribute("data-renr-pick") || "-1", 10)];
        if (s) { pick(s); }
    });
    findInput.addEventListener("blur", function () { window.setTimeout(closeResults, 150); });

    /** @param {Student} s */
    function pick(s) {
        closeResults();
        findInput.value = s.studentNo + " " + DASH + " " + s.name;
        pickedLabel = findInput.value;
        window.clearTimeout(searchTimer);
        searchSeq++;   // an answer still on its way is for the old text
        findStatus.textContent = "";
        loadStudent(s.id);
    }

    // ================================================================
    // One student in the chosen term
    // ================================================================
    var studentSeq = 0;
    /** @type {string} */
    var lastStudentId = "";

    /** @param {string} id */
    function loadStudent(id) {
        if (!term) { return; }
        lastStudentId = id;
        var seq = ++studentSeq;
        var t = term;
        showMain("loading");
        Promise.all([
            callServer(withQuery(urls.enrollments, { studentId: id, termId: t.id }), null),
            callServer(withQuery(urls.subjects, { studentId: id, termId: t.id }), null)
        ]).then(function (answers) {
            if (seq !== studentSeq) { return; }
            var data = answers[0];
            var rawStudent = prop(data, "student");
            var s = readStudent(rawStudent);
            var list = prop(data, "enrollments");
            var subjectList = prop(answers[1], "subjects");
            if (!s || !Array.isArray(list) || !Array.isArray(subjectList)) { throw problem("badresponse"); }
            // the status for this term comes as studentTerm: { status, sectionId, sectionName } (or null)
            var st = prop(data, "studentTerm");
            var status = str(prop(st, "status"));
            s.status = status === "Regular" || status === "Irregular" ? status : "";
            s.sectionId = s.status === "Regular" ? str(prop(st, "sectionId")) : "";
            s.sectionName = s.status === "Regular" ? str(prop(st, "sectionName")).trim() : "";
            /** @type {Enrollment[]} */
            var rows = [];
            list.forEach(function (raw) {
                var e = readEnrollment(raw);
                if (e) { rows.push(e); }
            });
            rows.sort(function (a, b) {
                return (a.status === b.status ? 0 : a.status === "Enrolled" ? -1 : 1) || a.subjectCode.localeCompare(b.subjectCode);
            });
            /** @type {SubjectOption[]} */
            var subs = [];
            subjectList.forEach(function (raw) {
                var id2 = str(prop(raw, "id"));
                var code = str(prop(raw, "code")).trim();
                if (!id2 || !code) { return; }
                subs.push({ id: id2, code: code, title: str(prop(raw, "title")).trim(), units: num(prop(raw, "units")), enrolled: readEnrollment(prop(raw, "enrolled")) });
            });
            subs.sort(function (a, b) { return a.code.localeCompare(b.code); });
            student = s;
            enrollments = rows;
            subjects = subs;
            renderStudent();
            showMain("student");
        }).catch(function (err) {
            if (seq !== studentSeq) { return; }
            var p = asProblem(err);
            if (p.kind === "notconnected") { showNotConnected(); }
            mainError.textContent = " " + problemText(p);
            showMain("error");
        });
    }

    req(page, "[data-renr-main-retry]", HTMLButtonElement).addEventListener("click", function () {
        if (lastStudentId) { loadStudent(lastStudentId); }
    });

    var statusValue = req(page, "[data-renr-s-status]", HTMLElement);
    var statusHelp = req(page, "[data-renr-s-status-help]", HTMLElement);
    var statusBtn = req(page, "[data-renr-open-status]", HTMLButtonElement);

    function renderStudent() {
        if (!student || !term) { return; }
        var s = student;
        req(page, "[data-renr-s-no]", HTMLElement).textContent = s.studentNo;
        req(page, "[data-renr-s-name]", HTMLElement).textContent = s.name || DASH;
        var progEl = req(page, "[data-renr-s-program]", HTMLElement);
        var yearEl = req(page, "[data-renr-s-year]", HTMLElement);
        progEl.textContent = s.programCode || "Not set";
        progEl.classList.toggle("gw-renr-notset", !s.programCode);
        yearEl.textContent = yearText(s.yearLevel) || "Not set";
        yearEl.classList.toggle("gw-renr-notset", !s.yearLevel);

        statusValue.textContent = "";
        if (s.status === "Regular") {
            statusValue.appendChild(make("span", "gw-badge gw-renr-kind gw-renr-kind-regular", "Regular"));
            statusValue.appendChild(document.createTextNode(" " + (s.sectionName || "")));
            statusHelp.textContent = "Every subject this term uses " + (s.sectionName || "the assigned section") + ".";
        } else if (s.status === "Irregular") {
            statusValue.appendChild(make("span", "gw-badge gw-renr-kind gw-renr-kind-irregular", "Irregular"));
            statusHelp.textContent = "A section is chosen for each subject.";
        } else {
            statusValue.appendChild(make("span", "gw-badge gw-renr-kind gw-renr-kind-none", "Not set"));
            statusHelp.textContent = "Set Regular or Irregular for " + term.name + " before enrolling.";
        }
        statusBtn.textContent = s.status ? "Change status" : "Set status";
        statusBtn.disabled = !term.isOpen;
        renderAddForm();
        renderList();
    }

    // ================================================================
    // Enroll in a subject
    // ================================================================
    var addForm = req(page, "#gw-renr-add-form", HTMLFormElement);
    var addBlocked = req(page, "[data-renr-add-blocked]", HTMLElement);
    var addError = req(page, "[data-renr-add-error]", HTMLElement);
    var subjectSelect = req(page, "#gw-renr-subject", HTMLSelectElement);
    var sectionSelect = req(page, "#gw-renr-section", HTMLSelectElement);
    var sectionHint = req(page, "#gw-renr-section-hint", HTMLElement);
    var enrollBtn = req(page, "[data-renr-enroll]", HTMLButtonElement);
    /** @type {Record<string, HTMLElement>} */
    var addErrors = {
        subjectId: req(page, "#gw-renr-subject-error", HTMLElement),
        sectionId: req(page, "#gw-renr-section-error", HTMLElement)
    };
    /** @type {Record<string, HTMLSelectElement>} */
    var addInputs = { subjectId: subjectSelect, sectionId: sectionSelect };
    /** @type {SectionOption[]} */
    var sectionOptions = [];
    var optionsSeq = 0;
    var enrolling = false;

    /** @param {Record<string, string>} errors */
    function showAddErrors(errors) {
        Object.keys(addInputs).forEach(function (k) {
            var msg = errors[k] || "";
            addErrors[k].textContent = msg;
            addErrors[k].hidden = !msg;
            addInputs[k].classList.toggle("gw-input-bad", !!msg);
            addInputs[k].setAttribute("aria-invalid", msg ? "true" : "false");
        });
    }

    /** @param {string} text */
    function showAddError(text) {
        addError.textContent = text;
        addError.hidden = !text;
    }

    /** Why nothing can be enrolled right now ("" when enrolling is possible). */
    function addBlocker() {
        if (!term || !student) { return "Choose a student first."; }
        if (!term.isOpen) { return "Enrollment for " + term.name + " is closed."; }
        if (!student.status) { return "Set " + student.studentNo + " as Regular or Irregular for this term first (Status this term, above)."; }
        if (!subjects.length) { return "No subjects are offered yet. Add them on the Subjects page."; }
        return "";
    }

    /** @param {string} text */
    function resetSections(text) {
        sectionOptions = [];
        sectionSelect.textContent = "";
        sectionSelect.appendChild(new Option(text, ""));
        sectionSelect.disabled = true;
        sectionHint.hidden = true;
    }

    function renderAddForm() {
        showAddErrors({});
        showAddError("");
        var blocker = addBlocker();
        addBlocked.textContent = blocker;
        addBlocked.hidden = !blocker || !student;
        subjectSelect.textContent = "";
        subjectSelect.appendChild(new Option(subjects.length ? "Choose a subject" : "No subjects offered", ""));
        subjects.forEach(function (sub) {
            var label = sub.code + " " + DASH + " " + sub.title + " (" + unitsText(sub.units) + " " + plural(sub.units, "unit", "units") + ")";
            var o = new Option(sub.enrolled ? label + " " + DASH + " already enrolled, " + (sub.enrolled.sectionName || "this term") : label, sub.id);
            o.disabled = !!sub.enrolled;
            subjectSelect.appendChild(o);
        });
        subjectSelect.disabled = !!blocker;
        resetSections(blocker ? DASH : "Choose a subject first");
        enrollBtn.disabled = true;
    }

    /** @param {SectionOption} o */
    function sectionLabel(o) {
        // short on purpose: section name and seats left (the reason is added only when it cannot be chosen)
        return o.name + " " + DOT + " " + o.seatsLeft + " " + plural(o.seatsLeft, "seat", "seats") + " left"
            + (o.available ? "" : " " + DASH + " " + (o.reason || "not available"));
    }

    subjectSelect.addEventListener("change", function () {
        showAddErrors({});
        showAddError("");
        if (!term || !student || !subjectSelect.value) {
            resetSections("Choose a subject first");
            enrollBtn.disabled = true;
            return;
        }
        var seq = ++optionsSeq;
        var who = student;
        resetSections("Loading sections\u2026");
        enrollBtn.disabled = true;
        callServer(withQuery(urls.sectionOptions, { studentId: who.id, termId: term.id, subjectId: subjectSelect.value }), null).then(function (data) {
            if (seq !== optionsSeq) { return; }
            var list = prop(data, "sections");
            if (!Array.isArray(list)) { throw problem("badresponse"); }
            /** @type {SectionOption[]} */
            var read = [];
            list.forEach(function (raw) {
                var id = str(prop(raw, "id"));
                var name = str(prop(raw, "name")).trim();
                if (!id || !name) { return; }
                var cls = prop(raw, "class");
                var hasClass = !!cls && typeof cls === "object";
                read.push({
                    id: id, name: name,
                    programCode: str(prop(raw, "programCode")).trim(),
                    yearLevel: num(prop(raw, "yearLevel")),
                    capacity: num(prop(raw, "capacity")),
                    seatsLeft: num(prop(raw, "seatsLeft")),
                    faculty: hasClass ? str(prop(prop(cls, "faculty"), "name")).trim() : "",
                    hasClass: hasClass,
                    available: prop(raw, "available") !== false,
                    reason: str(prop(raw, "reason")).trim()
                });
            });
            // a Regular student follows their one section (the server lists only it; this keeps it so)
            if (who.status === "Regular") { read = read.filter(function (o) { return o.id === who.sectionId; }); }
            sectionOptions = read;
            sectionSelect.textContent = "";
            if (!read.length) {
                sectionSelect.appendChild(new Option(who.status === "Regular" ? "Section " + (who.sectionName || "") + " is not available" : "No sections in this term", ""));
                sectionSelect.disabled = true;
                sectionHint.textContent = who.status === "Regular"
                    ? who.studentNo + " is Regular in " + (who.sectionName || "a section") + ", which is not available for this subject. Tag the student Irregular to use another section."
                    : "Add sections on the Sections page.";
                sectionHint.hidden = false;
                return;
            }
            sectionSelect.appendChild(new Option(who.status === "Regular" ? "Choose the section" : "Choose a section", ""));
            read.forEach(function (o) {
                var opt = new Option(sectionLabel(o), o.id);
                opt.disabled = !o.available;
                sectionSelect.appendChild(opt);
            });
            sectionSelect.disabled = false;
            var usable = read.filter(function (o) { return o.available; });
            if (who.status === "Regular" && usable.length === 1) { sectionSelect.value = usable[0].id; }
            sectionHint.textContent = who.status === "Regular"
                ? "Regular: " + who.studentNo + " uses " + (who.sectionName || "the assigned section") + " for every subject this term."
                : "Irregular: any section of this term. If no professor has created the class yet, the student joins it automatically when it is created.";
            sectionHint.hidden = false;
            enrollBtn.disabled = !sectionSelect.value;
        }).catch(function (err) {
            if (seq !== optionsSeq) { return; }
            var p = asProblem(err);
            if (p.kind === "notconnected") { showNotConnected(); }
            resetSections("Sections not available");
            showAddError("The sections could not be loaded. " + problemText(p));
        });
    });

    sectionSelect.addEventListener("change", function () {
        enrollBtn.disabled = !sectionSelect.value || enrolling;
        if (sectionSelect.value) { showAddErrors({}); }
    });

    addForm.addEventListener("submit", function (e) {
        e.preventDefault();
        if (enrolling || !term || !student) { return; }
        var blocker = addBlocker();
        if (blocker) { showAddError(blocker); return; }
        /** @type {Record<string, string>} */
        var errors = {};
        if (!subjectSelect.value) { errors.subjectId = "Choose a subject."; }
        else if (!sectionSelect.value) { errors.sectionId = "Choose a section."; }
        var chosen = sectionOptions.filter(function (o) { return o.id === sectionSelect.value; })[0];
        if (!errors.sectionId && chosen && !chosen.available) { errors.sectionId = chosen.reason || "This section is not available."; }
        if (!errors.sectionId && chosen && student.status === "Regular" && chosen.id !== student.sectionId) {
            errors.sectionId = student.studentNo + " is Regular in " + student.sectionName + " this term. Tag the student Irregular to use another section.";
        }
        showAddErrors(errors);
        if (errors.subjectId || errors.sectionId) { (errors.subjectId ? subjectSelect : sectionSelect).focus(); return; }
        var sub = subjects.filter(function (x) { return x.id === subjectSelect.value; })[0];
        var who = student;
        enrolling = true;
        enrollBtn.disabled = true;
        enrollBtn.textContent = "Enrolling...";
        callServer(urls.enroll, { studentId: who.id, termId: term.id, subjectId: subjectSelect.value, sectionId: sectionSelect.value }).then(function (data) {
            if (prop(data, "ok") === true) {
                GW.toast("success", str(prop(data, "message")) || (who.studentNo + " is enrolled in " + (sub ? sub.code : "the subject") + " (" + (chosen ? chosen.name : "") + ")."), { title: "Enrolled" });
                loadStudent(who.id);
                return;
            }
            var errs = readErrors(prop(data, "errors"));
            showAddErrors({ subjectId: errs.subjectId || "", sectionId: errs.sectionId || errs.classId || "" });
            showAddError("Not enrolled. " + refusal(data));
        }).catch(function (err) {
            var p = asProblem(err);
            if (p.kind === "notconnected") { showNotConnected(); }
            showAddError("Not enrolled. " + problemText(p));
        }).then(function () {
            enrolling = false;
            enrollBtn.textContent = "Enroll";
            enrollBtn.disabled = !sectionSelect.value;
        });
    });

    // ================================================================
    // Enrollment records
    // ================================================================
    var searchInput = req(page, "#gw-renr-search", HTMLInputElement);
    var showSelect = req(page, "#gw-renr-show", HTMLSelectElement);
    var countText = req(page, "#gw-renr-count", HTMLElement);
    var rowsBody = req(page, "[data-renr-rows]", HTMLElement);
    var listStates = all(page, "[data-renr-list-state]", HTMLElement);

    /** @param {string} name */
    function showList(name) {
        listStates.forEach(function (el) { el.hidden = el.getAttribute("data-renr-list-state") !== name; });
    }

    function renderList() {
        var open = !!term && term.isOpen;
        var enrolled = enrolledRows();
        var dropped = enrollments.length - enrolled.length;
        var units = enrolled.reduce(function (sum, e) { return sum + e.units; }, 0);
        countText.textContent = enrollments.length
            ? enrolled.length + " enrolled (" + unitsText(units) + " " + plural(units, "unit", "units") + ")" + (dropped ? ", " + dropped + " dropped" : "") + "."
            : "";
        searchInput.disabled = !enrollments.length;
        showSelect.disabled = !enrollments.length;
        if (!enrollments.length) { showList("empty"); return; }
        var words = squash(searchInput.value).split(" ").filter(Boolean);
        var show = showSelect.value;
        var rows = enrollments.filter(function (e) {
            return (show === "all" || e.status === show) && words.every(function (w) { return e.search.indexOf(w) !== -1; });
        });
        if (!rows.length) { showList("nomatch"); return; }
        rowsBody.textContent = "";
        rows.forEach(function (e) {
            var tr = document.createElement("tr");
            if (e.status === "Dropped") { tr.className = "gw-catalog-row-off"; }
            var subj = make("td", "gw-catalog-name");
            subj.appendChild(make("code", "gw-acct-id", e.subjectCode));
            subj.appendChild(make("span", "gw-renr-subject-title", e.subjectTitle));
            // on phones the units, class and date columns are hidden and shown here instead
            subj.appendChild(make("span", "gw-catalog-phone-line",
                unitsText(e.units) + " " + plural(e.units, "unit", "units") + " " + DOT + " " + (e.facultyName || "Waiting for a class") +
                (e.status === "Dropped" && e.droppedAt ? " " + DOT + " dropped " + dateText(e.droppedAt) : e.enrolledAt ? " " + DOT + " " + dateText(e.enrolledAt) : "")));
            var phoneStatus = make("span", "gw-renr-phone-status");
            phoneStatus.appendChild(make("span", "gw-badge " + (e.status === "Enrolled" ? "gw-catalog-on" : "gw-catalog-off"), e.status));
            subj.appendChild(phoneStatus);
            tr.appendChild(subj);
            tr.appendChild(make("td", "gw-catalog-num gw-renr-wide", unitsText(e.units)));
            tr.appendChild(make("td", "gw-renr-section-cell", e.sectionName || DASH));
            var cls = make("td", "gw-renr-wide");
            if (e.facultyName) { cls.textContent = e.facultyName; }
            else { cls.appendChild(make("span", "gw-badge gw-catalog-off", "Waiting for a class")); }
            tr.appendChild(cls);
            var st = make("td", "gw-renr-status-cell");
            var badge = make("span", "gw-badge " + (e.status === "Enrolled" ? "gw-catalog-on" : "gw-catalog-off"), e.status);
            if (e.status === "Dropped" && e.dropReason) { badge.title = "Reason: " + e.dropReason; }
            st.appendChild(badge);
            tr.appendChild(st);
            var when = e.status === "Dropped" ? (e.droppedAt ? "Dropped " + dateText(e.droppedAt) : "Dropped") : (e.enrolledAt ? "Enrolled " + dateText(e.enrolledAt) : DASH);
            tr.appendChild(make("td", "gw-renr-wide gw-renr-date", when));
            var actions = make("td", "gw-catalog-actions");
            if (e.status === "Enrolled" && open) {
                var drop = document.createElement("button");
                drop.type = "button";
                drop.className = "gw-btn gw-btn-small gw-btn-outline gw-renr-drop";
                drop.textContent = "Drop";
                drop.setAttribute("aria-label", "Drop " + e.subjectCode + " (" + e.sectionName + ")");
                drop.setAttribute("data-renr-drop", e.id);
                actions.appendChild(drop);
            }
            tr.appendChild(actions);
            rowsBody.appendChild(tr);
        });
        showList("table");
        if (words.length || show !== "all") {
            countText.textContent = rows.length + " of " + enrollments.length + " " + plural(enrollments.length, "record", "records") + " shown.";
        }
    }

    searchInput.addEventListener("input", renderList);
    showSelect.addEventListener("change", renderList);
    req(page, "[data-renr-clear]", HTMLButtonElement).addEventListener("click", function () {
        searchInput.value = "";
        showSelect.value = "all";
        renderList();
    });

    // ================================================================
    // Drop (confirmation with an optional reason; grades are kept)
    // ================================================================
    var dropModal = req(document, "#gw-renr-drop-modal", HTMLElement);
    var dropForm = req(dropModal, "#gw-renr-drop-form", HTMLFormElement);
    var dropTitle = req(dropModal, "[data-renr-drop-title]", HTMLElement);
    var dropWhat = req(dropModal, "[data-renr-drop-what]", HTMLElement);
    var dropReason = req(dropModal, "#gw-renr-drop-reason", HTMLTextAreaElement);
    var dropError = req(dropModal, "[data-renr-drop-error]", HTMLElement);
    var dropBtn = req(dropModal, "[data-renr-drop-confirm]", HTMLButtonElement);
    /** @type {Enrollment | null} */
    var dropping = null;
    var dropBusy = false;

    rowsBody.addEventListener("click", function (e) {
        var target = e.target instanceof Element ? e.target.closest("[data-renr-drop]") : null;
        if (!target || !student) { return; }
        var id = target.getAttribute("data-renr-drop");
        var row = enrollments.filter(function (x) { return x.id === id; })[0];
        if (!row) { return; }
        dropping = row;
        dropReason.value = "";
        dropError.hidden = true;
        dropBtn.disabled = false;
        dropTitle.textContent = "Drop " + row.subjectCode + "?";
        dropWhat.textContent = "";
        dropWhat.appendChild(make("strong", "", student.studentNo + " " + student.name));
        dropWhat.appendChild(document.createTextNode(" will be dropped from "));
        dropWhat.appendChild(make("strong", "", row.subjectCode + " " + row.subjectTitle));
        dropWhat.appendChild(document.createTextNode(" in " + (row.sectionName || "this section") + (term ? ", " + term.name : "") + "."));
        GW.modal.open(dropModal, { focus: req(dropModal, ".gw-modal-foot [data-modal-close]", HTMLButtonElement) });
    });

    dropForm.addEventListener("submit", function (e) {
        e.preventDefault();
        if (dropBusy || !dropping || !student) { return; }
        var row = dropping;
        var who = student;
        dropBusy = true;
        dropBtn.disabled = true;
        dropBtn.textContent = "Dropping...";
        dropError.hidden = true;
        callServer(urls.drop, { enrollmentId: row.id, reason: dropReason.value.trim().slice(0, 200) }).then(function (data) {
            if (prop(data, "ok") === true) {
                GW.modal.close(dropModal);
                GW.toast("success", str(prop(data, "message")) || (who.studentNo + " was dropped from " + row.subjectCode + ". Grades and history are kept."), { title: "Enrollment dropped" });
                loadStudent(who.id);
                return;
            }
            dropError.textContent = "Not dropped. " + refusal(data);
            dropError.hidden = false;
        }).catch(function (err) {
            var p = asProblem(err);
            if (p.kind === "notconnected") { showNotConnected(); }
            dropError.textContent = "Not dropped. " + problemText(p);
            dropError.hidden = false;
        }).then(function () {
            dropBusy = false;
            dropBtn.disabled = false;
            dropBtn.textContent = "Drop enrollment";
        });
    });

    // ================================================================
    // Regular / Irregular for the term
    // ================================================================
    var statusModal = req(document, "#gw-renr-status-modal", HTMLElement);
    var statusForm = req(statusModal, "#gw-renr-status-form", HTMLFormElement);
    var statusTitle = req(statusModal, "[data-renr-status-title]", HTMLElement);
    var statusIntro = req(statusModal, "[data-renr-status-intro]", HTMLElement);
    var statusError = req(statusModal, "[data-renr-status-error]", HTMLElement);
    var regularNote = req(statusModal, "[data-renr-regular-note]", HTMLElement);
    var sectionBox = req(statusModal, "[data-renr-status-section]", HTMLElement);
    var statusSection = req(statusModal, "#gw-renr-status-sectionid", HTMLSelectElement);
    var statusSectionHint = req(statusModal, "#gw-renr-status-section-hint", HTMLElement);
    var statusSectionError = req(statusModal, "#gw-renr-status-section-error", HTMLElement);
    var statusSave = req(statusModal, "[data-renr-status-save]", HTMLButtonElement);
    var radios = all(statusModal, 'input[name="status"]', HTMLInputElement);
    var statusBusy = false;

    /** @returns {string} */
    function chosenKind() {
        var r = radios.filter(function (x) { return x.checked; })[0];
        return r ? r.value : "";
    }

    /** The sections a Regular student may follow: this term, the student's program AND year level. */
    function regularChoices() {
        if (!term || !student) { return []; }
        var s = student;
        return (sectionsByTerm[term.id] || []).filter(function (x) { return x.programCode === s.programCode && x.yearLevel === s.yearLevel; });
    }

    function syncStatusForm() {
        var regular = chosenKind() === "Regular";
        sectionBox.hidden = !regular;
        statusSectionError.hidden = true;
        statusSection.classList.remove("gw-input-bad");
    }

    radios.forEach(function (r) { r.addEventListener("change", syncStatusForm); });

    /** @returns {Promise<Section[]>} */
    function ensureSections() {
        if (!term) { return Promise.resolve([]); }
        var t = term;
        if (sectionsByTerm[t.id]) { return Promise.resolve(sectionsByTerm[t.id]); }
        return callServer(withQuery(urls.sections, { termId: t.id }), null).then(function (data) {
            var list = prop(data, "sections");
            if (!Array.isArray(list)) { throw problem("badresponse"); }
            /** @type {Section[]} */
            var read = [];
            list.forEach(function (raw) {
                var id = str(prop(raw, "id"));
                var name = str(prop(raw, "name")).trim();
                if (id && name) { read.push({ id: id, name: name, programCode: str(prop(raw, "programCode")).trim(), yearLevel: num(prop(raw, "yearLevel")) }); }
            });
            read.sort(function (a, b) { return a.name.localeCompare(b.name, undefined, { numeric: true }); });
            sectionsByTerm[t.id] = read;
            return read;
        });
    }

    statusBtn.addEventListener("click", function () {
        if (!student || !term || !term.isOpen) { return; }
        var s = student;
        var t = term;
        statusBtn.disabled = true;
        ensureSections().then(function () {
            openStatus(s, t, "");
        }).catch(function (err) {
            var p = asProblem(err);
            if (p.kind === "notconnected") { showNotConnected(); }
            openStatus(s, t, "The sections of " + t.name + " could not be loaded, so the student cannot be tagged Regular right now. " + problemText(p));
        }).then(function () { statusBtn.disabled = !term || !term.isOpen; });
    });

    /**
     * @param {Student} s
     * @param {Term} t
     * @param {string} sectionsProblem
     */
    function openStatus(s, t, sectionsProblem) {
        statusTitle.textContent = "Status for " + t.name;
        statusIntro.textContent = s.studentNo + " " + s.name + (s.programCode ? " " + DOT + " " + s.programCode : "") + (s.yearLevel ? " " + yearText(s.yearLevel) : "");
        statusError.hidden = true;
        var missing = !s.programCode || !s.yearLevel;
        var choices = sectionsProblem ? [] : regularChoices();
        var regularRadio = radios.filter(function (x) { return x.value === "Regular"; })[0];
        var irregularRadio = radios.filter(function (x) { return x.value === "Irregular"; })[0];
        // decision 26: without a Program and Year Level a student remains Irregular
        var regularBlocked = missing ? s.studentNo + " has no " + (!s.programCode ? "Program" : "Year Level") + " yet, so the student remains Irregular until it is set on the Students page."
            : sectionsProblem ? sectionsProblem
            : !choices.length ? "There is no " + s.programCode + " " + ordinal(s.yearLevel) + "-year section in " + t.name + ". Add one on the Sections page to tag the student Regular."
            : "";
        regularRadio.disabled = !!regularBlocked && s.status !== "Regular";
        regularNote.textContent = regularBlocked;
        regularNote.hidden = !regularBlocked;
        statusSection.textContent = "";
        statusSection.appendChild(new Option(choices.length ? "Choose a section" : "No matching section", ""));
        choices.forEach(function (x) { statusSection.appendChild(new Option(x.name, x.id)); });
        if (s.status === "Regular" && s.sectionId && !choices.some(function (x) { return x.id === s.sectionId; })) {
            statusSection.appendChild(new Option(s.sectionName || "Current section", s.sectionId));
        }
        statusSectionHint.textContent = s.programCode && s.yearLevel
            ? "Sections of " + s.programCode + ", " + ordinal(s.yearLevel) + " year, in this term. Every subject this term will use this section."
            : "";
        regularRadio.checked = s.status === "Regular";
        irregularRadio.checked = s.status === "Irregular" || (!s.status && !!regularBlocked);
        statusSection.value = s.status === "Regular" ? s.sectionId : (choices.length === 1 ? choices[0].id : "");
        syncStatusForm();
        statusSave.disabled = false;
        GW.modal.open(statusModal, { focus: (radios.filter(function (x) { return x.checked && !x.disabled; })[0]) || irregularRadio });
    }

    statusForm.addEventListener("submit", function (e) {
        e.preventDefault();
        if (statusBusy || !student || !term) { return; }
        var s = student;
        var t = term;
        var kind = chosenKind();
        statusError.hidden = true;
        if (!kind) {
            statusError.textContent = "Choose Regular or Irregular.";
            statusError.hidden = false;
            return;
        }
        var sectionId = kind === "Regular" ? statusSection.value : "";
        if (kind === "Regular") {
            var msg = "";
            if (!s.programCode || !s.yearLevel) { msg = "Set the program and year level of " + s.studentNo + " on the Students page first."; }
            else if (!sectionId) { msg = "Choose the section " + s.studentNo + " follows this term."; }
            else {
                // every subject this term must already be in the chosen section
                var outside = enrolledRows().filter(function (x) { return x.sectionId !== sectionId; })[0];
                if (outside) { msg = s.studentNo + " is enrolled in " + outside.subjectCode + " in " + outside.sectionName + ". Drop it or keep the student Irregular."; }
            }
            if (msg) {
                statusSectionError.textContent = msg;
                statusSectionError.hidden = false;
                statusSection.classList.add("gw-input-bad");
                statusSection.focus();
                return;
            }
        }
        if (kind === s.status && sectionId === (s.status === "Regular" ? s.sectionId : "")) {
            GW.modal.close(statusModal);
            GW.toast("success", "Nothing changed for " + s.studentNo + ".", { title: "No changes" });
            return;
        }
        statusBusy = true;
        statusSave.disabled = true;
        statusSave.textContent = "Saving...";
        callServer(urls.status, { studentId: s.id, termId: t.id, status: kind, sectionId: sectionId }).then(function (data) {
            if (prop(data, "ok") === true) {
                GW.modal.close(statusModal);
                var section = (sectionsByTerm[t.id] || []).filter(function (x) { return x.id === sectionId; })[0];
                GW.toast("success", str(prop(data, "message")) || (s.studentNo + " is " + kind + (section ? " in " + section.name : "") + " for " + t.name + "."), { title: "Status saved" });
                loadStudent(s.id);
                return;
            }
            statusError.textContent = "Not saved. " + refusal(data);
            statusError.hidden = false;
        }).catch(function (err) {
            var p = asProblem(err);
            if (p.kind === "notconnected") { showNotConnected(); }
            statusError.textContent = "Not saved. " + problemText(p);
            statusError.hidden = false;
        }).then(function () {
            statusBusy = false;
            statusSave.disabled = false;
            statusSave.textContent = "Save status";
        });
    });

    // ---------- start ----------
    showMain("none");
    loadTerms();
})();
