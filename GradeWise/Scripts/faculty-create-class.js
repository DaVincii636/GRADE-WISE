/// <reference path="gw-globals.d.ts" />
// Faculty > Create class (Views/Faculty/CreateClass.cshtml): one of the professor's authorized subjects, in an official
// section, in an open term (Docs/Registrar-API.md, sections 8.2 and 8.6). Unique per subject + section + term; the
// students officially enrolled in it join the roster automatically. "Created" is shown only after the server says so.

(function () {
    "use strict";

    var pageEl = document.getElementById("gw-fcreate");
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
        if (!(el instanceof type)) { throw new Error("Create class page: " + selector + " is missing."); }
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
        options: page.getAttribute("data-options-url") || "",
        save: page.getAttribute("data-save-url") || "",
        course: page.getAttribute("data-course-url") || "",
        roster: page.getAttribute("data-roster-url") || ""
    };
    var token = req(document, '#gw-fcc-token input[name="__RequestVerificationToken"]', HTMLInputElement).value;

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
            case "notconnected": return "Creating classes is not connected to the database yet.";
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

    var connectionBanner = req(page, "[data-fcc-connection]", HTMLElement);
    var notConnected = false;

    function showNotConnected() {
        notConnected = true;
        connectionBanner.textContent = "";
        connectionBanner.appendChild(make("strong", "", "Not connected to the server yet. "));
        connectionBanner.appendChild(document.createTextNode(
            "Your subjects and the official sections cannot be loaded, and no class can be created, until the server side of this page is ready. Nothing on this page has been saved."));
        connectionBanner.hidden = false;
    }

    // ================================================================
    // Create class: GET CreateClassOptions, POST SaveClass
    // ================================================================
    /** @typedef {{ id: string, name: string, isCurrent: boolean }} Term */
    /** @typedef {{ code: string, name: string, yearLevels: number }} Program */
    /**
     * @typedef {{ id: string, termId: string, name: string, programCode: string, yearLevel: number, capacity: number,
     *             taken: Record<string, boolean>, enrolled: Record<string, number> }} Section
     */
    /** @typedef {{ id: string, code: string, title: string, units: number }} Subject */

    /** @type {Term[]} */ var terms = [];
    /** @type {Program[]} */ var programs = [];
    /** @type {Section[]} */ var sections = [];
    /** @type {Subject[]} */ var subjects = [];

    var states = all(page, "[data-fcc-state]", HTMLElement);
    var errorText = req(page, "[data-fcc-error]", HTMLElement);
    var form = req(page, "#gw-fcc-form", HTMLFormElement);
    var formError = req(page, "[data-fcc-form-error]", HTMLElement);
    var termSelect = req(page, "#fcc-term", HTMLSelectElement);
    var programSelect = req(page, "#fcc-program", HTMLSelectElement);
    var yearSelect = req(page, "#fcc-year", HTMLSelectElement);
    var sectionSelect = req(page, "#fcc-section", HTMLSelectElement);
    var sectionHint = req(page, "#fcc-section-hint", HTMLElement);
    var subjectSelect = req(page, "#fcc-subject", HTMLSelectElement);
    var summary = req(page, "[data-fcc-summary]", HTMLElement);
    var saveBtn = req(page, "[data-fcc-save]", HTMLButtonElement);
    /** @type {Record<string, HTMLSelectElement>} */
    var inputs = { termId: termSelect, programCode: programSelect, yearLevel: yearSelect, sectionId: sectionSelect, subjectId: subjectSelect };
    /** @type {Record<string, HTMLElement>} */
    var errorEls = {
        termId: req(page, "#fcc-term-error", HTMLElement),
        programCode: req(page, "#fcc-program-error", HTMLElement),
        yearLevel: req(page, "#fcc-year-error", HTMLElement),
        sectionId: req(page, "#fcc-section-error", HTMLElement),
        subjectId: req(page, "#fcc-subject-error", HTMLElement)
    };
    var FIELD_ORDER = ["termId", "programCode", "yearLevel", "sectionId", "subjectId"];
    var busy = false;
    var tried = false;

    /** @param {string} name */
    function showState(name) {
        states.forEach(function (el) { el.hidden = el.getAttribute("data-fcc-state") !== name; });
    }

    /**
     * @param {HTMLSelectElement} select
     * @param {string} first
     */
    function reset(select, first) {
        select.textContent = "";
        select.appendChild(new Option(first, ""));
    }

    /** @param {Record<string, string>} errors */
    function showErrors(errors) {
        FIELD_ORDER.forEach(function (k) {
            var msg = errors[k] || "";
            errorEls[k].textContent = msg;
            errorEls[k].hidden = !msg;
            inputs[k].classList.toggle("gw-input-bad", !!msg);
            inputs[k].setAttribute("aria-invalid", msg ? "true" : "false");
        });
    }

    /** @param {string} text */
    function showFormError(text) {
        formError.textContent = text;
        formError.hidden = !text;
    }

    function chosenProgram() { return programs.filter(function (p) { return p.code === programSelect.value; })[0] || null; }
    function chosenSection() { return sections.filter(function (s) { return s.id === sectionSelect.value; })[0] || null; }
    function chosenSubject() { return subjects.filter(function (s) { return s.id === subjectSelect.value; })[0] || null; }
    function chosenTerm() { return terms.filter(function (t) { return t.id === termSelect.value; })[0] || null; }

    function fillYears() {
        var p = chosenProgram();
        var keep = yearSelect.value;
        reset(yearSelect, p ? "Choose a year level" : "Choose a program first");
        if (p) { for (var y = 1; y <= p.yearLevels; y++) { yearSelect.appendChild(new Option(ordinal(y) + " Year", String(y))); } }
        yearSelect.disabled = !p;
        if (keep && p && Number(keep) <= p.yearLevels) { yearSelect.value = keep; }
    }

    /** Sections of the chosen term, program and year level (decision E: program and year only filter the list). */
    function fillSections() {
        var keep = sectionSelect.value;
        var ready = !!termSelect.value && !!programSelect.value && !!yearSelect.value;
        var list = ready ? sections.filter(function (s) {
            return s.termId === termSelect.value && s.programCode === programSelect.value && s.yearLevel === Number(yearSelect.value);
        }) : [];
        reset(sectionSelect, !ready ? "Choose the term, program and year level first" : list.length ? "Choose a section" : "No section matches");
        list.forEach(function (s) { sectionSelect.appendChild(new Option(s.name + " " + DOT + " capacity " + s.capacity, s.id)); });
        sectionSelect.disabled = !list.length;
        if (keep && list.some(function (s) { return s.id === keep; })) { sectionSelect.value = keep; }
        else if (list.length === 1) { sectionSelect.value = list[0].id; }
        sectionHint.hidden = !(ready && !list.length);
        sectionHint.textContent = ready && !list.length ? "There is no official section for this program and year level in this term. Ask the Registrar to add one." : "";
    }

    /** Authorized subjects; one that already has a class in the chosen section cannot be chosen again (subject + section + term). */
    function fillSubjects() {
        var keep = subjectSelect.value;
        var sec = chosenSection();
        reset(subjectSelect, sec ? "Choose a subject" : "Choose a section first");
        subjects.forEach(function (s) {
            var taken = !!sec && !!sec.taken[s.id];
            var o = new Option(s.code + " " + DASH + " " + s.title + (taken ? " " + DASH + " already has a class in " + sec.name : ""), s.id);
            o.disabled = taken;
            subjectSelect.appendChild(o);
        });
        subjectSelect.disabled = !sec;
        if (keep && sec && !sec.taken[keep]) { subjectSelect.value = keep; }
    }

    function updateSummary() {
        var sec = chosenSection(), sub = chosenSubject(), t = chosenTerm();
        saveBtn.disabled = busy || !(sec && sub && t);
        if (!(sec && sub && t)) { summary.hidden = true; return; }
        var waiting = sec.enrolled[sub.id] || 0;
        summary.textContent = "";
        summary.appendChild(make("strong", "", sub.code + " " + sub.title));
        summary.appendChild(document.createTextNode(" in " + sec.name + ", " + t.name + ". "));
        summary.appendChild(document.createTextNode(waiting
            ? waiting + " " + plural(waiting, "student is", "students are") + " already officially enrolled and will be added to the roster."
            : "No students are enrolled yet; they join the roster as the Registrar enrolls them."));
        summary.hidden = false;
    }

    function check() {
        /** @type {Record<string, string>} */
        var e = {};
        if (!termSelect.value) { e.termId = "Choose an academic term."; }
        if (!programSelect.value) { e.programCode = "Choose a program."; }
        else if (!yearSelect.value) { e.yearLevel = "Choose a year level."; }
        if (!e.termId && !e.programCode && !e.yearLevel && !sectionSelect.value) { e.sectionId = "Choose a section."; }
        if (sectionSelect.value && !subjectSelect.value) { e.subjectId = "Choose a subject."; }
        var sec = chosenSection();
        if (sec && subjectSelect.value && sec.taken[subjectSelect.value]) {
            var sub = chosenSubject();
            e.sectionId = sec.name + " already has " + (sub ? "a " + sub.code : "this subject's") + " class this term.";
        }
        return e;
    }

    [termSelect, programSelect, yearSelect, sectionSelect, subjectSelect].forEach(function (s) {
        s.addEventListener("change", function () {
            if (s === programSelect) { fillYears(); }
            if (s !== sectionSelect && s !== subjectSelect) { fillSections(); }
            if (s !== subjectSelect) { fillSubjects(); }
            updateSummary();
            if (tried) { showErrors(check()); }
        });
    });

    function load() {
        showState("loading");
        callServer(urls.options, null).then(function (data) {
            var t = prop(data, "terms"), p = prop(data, "programs"), s = prop(data, "sections"), b = prop(data, "subjects");
            if (!Array.isArray(t) || !Array.isArray(p) || !Array.isArray(s) || !Array.isArray(b)) { throw problem("badresponse"); }
            terms = [];
            t.forEach(function (raw) {
                var id = str(prop(raw, "id")), name = str(prop(raw, "name")).trim();
                if (id && name) { terms.push({ id: id, name: name, isCurrent: prop(raw, "isCurrent") === true }); }
            });
            programs = [];
            p.forEach(function (raw) {
                var code = str(prop(raw, "code")).trim();
                if (code) { programs.push({ code: code, name: str(prop(raw, "name")).trim(), yearLevels: Math.max(0, Math.floor(num(prop(raw, "yearLevels")))) }); }
            });
            sections = [];
            s.forEach(function (raw) {
                var id = str(prop(raw, "id")), name = str(prop(raw, "name")).trim();
                if (!id || !name) { return; }
                /** @type {Record<string, boolean>} */
                var taken = {};
                var takenList = prop(raw, "takenSubjectIds");
                if (Array.isArray(takenList)) { takenList.forEach(function (x) { taken[str(x)] = true; }); }
                /** @type {Record<string, number>} */
                var enrolled = {};
                var counts = prop(raw, "enrolledBySubject");
                if (counts && typeof counts === "object") {
                    Object.keys(counts).forEach(function (k) { enrolled[k] = num(prop(counts, k)); });
                }
                sections.push({ id: id, termId: str(prop(raw, "termId")), name: name, programCode: str(prop(raw, "programCode")).trim(),
                    yearLevel: num(prop(raw, "yearLevel")), capacity: num(prop(raw, "capacity")), taken: taken, enrolled: enrolled });
            });
            sections.sort(function (x, y) { return x.name.localeCompare(y.name, undefined, { numeric: true }); });
            subjects = [];
            b.forEach(function (raw) {
                var id = str(prop(raw, "id")), code = str(prop(raw, "code")).trim();
                if (id && code) { subjects.push({ id: id, code: code, title: str(prop(raw, "title")).trim(), units: num(prop(raw, "units")) }); }
            });
            subjects.sort(function (x, y) { return x.code.localeCompare(y.code); });

            if (!subjects.length) { showState("nosubjects"); return; }
            if (!terms.length) { showState("noterms"); return; }
            reset(termSelect, "Choose a term");
            terms.forEach(function (x) { termSelect.appendChild(new Option(x.name + (x.isCurrent ? " (current)" : ""), x.id)); });
            var current = terms.filter(function (x) { return x.isCurrent; })[0];
            termSelect.value = current ? current.id : (terms.length === 1 ? terms[0].id : "");
            reset(programSelect, "Choose a program");
            programs.forEach(function (x) { programSelect.appendChild(new Option(x.name ? x.code + " " + DASH + " " + x.name : x.code, x.code)); });
            fillYears();
            fillSections();
            fillSubjects();
            updateSummary();
            showErrors({});
            showFormError("");
            showState("form");
        }).catch(function (err) {
            var p = asProblem(err);
            if (p.kind === "notconnected") { showNotConnected(); }
            errorText.textContent = problemText(p);
            showState("error");
        });
    }

    form.addEventListener("submit", function (e) {
        e.preventDefault();
        if (busy) { return; }
        tried = true;
        showFormError("");
        var errors = check();
        showErrors(errors);
        var bad = FIELD_ORDER.filter(function (k) { return !!errors[k]; })[0];
        if (bad) { inputs[bad].focus(); return; }
        var sec = chosenSection(), sub = chosenSubject(), t = chosenTerm();
        busy = true;
        saveBtn.disabled = true;
        saveBtn.textContent = "Creating...";
        callServer(urls.save, { termId: termSelect.value, programCode: programSelect.value, yearLevel: yearSelect.value,
            sectionId: sectionSelect.value, subjectId: subjectSelect.value }).then(function (data) {
            if (prop(data, "ok") === true) {
                var classId = str(prop(data, "classId"));
                var added = num(prop(data, "rosterAdded"));
                var label = (sub ? sub.code : "The class") + " in " + (sec ? sec.name : "the section") + (t ? ", " + t.name : "");
                req(page, "[data-fcc-done-text]", HTMLElement).textContent = str(prop(data, "message")) ||
                    (label + " was created. " + added + " officially enrolled " + plural(added, "student was", "students were") + " added to the roster.");
                var open = req(page, "[data-fcc-open]", HTMLAnchorElement);
                var roster = req(page, "[data-fcc-roster]", HTMLAnchorElement);
                open.hidden = !classId;
                roster.hidden = !classId;
                if (classId) {
                    open.href = urls.course + "/" + encodeURIComponent(classId);
                    roster.href = urls.roster + "/" + encodeURIComponent(classId) + (/(?:^|[?&])preview=1(?:&|$)/.test(window.location.search) ? "?preview=1" : "");
                }
                if (sec && sub) { sec.taken[sub.id] = true; }
                showState("done");
                GW.toast("success", label + " was created.", { title: "Class created" });
                return;
            }
            var errs = readErrors(prop(data, "errors"));
            showErrors(errs);
            showFormError("The class was not created. " + refusal(data));
            var first = FIELD_ORDER.filter(function (k) { return !!errs[k]; })[0];
            if (first) { inputs[first].focus(); }
        }).catch(function (err) {
            var p = asProblem(err);
            if (p.kind === "notconnected") { showNotConnected(); }
            showFormError("The class was not created. " + problemText(p));
        }).then(function () {
            busy = false;
            saveBtn.textContent = "Create class";
            updateSummary();
        });
    });

    req(page, "[data-fcc-again]", HTMLButtonElement).addEventListener("click", function () {
        tried = false;
        subjectSelect.value = "";
        fillSubjects();
        updateSummary();
        showErrors({});
        showFormError("");
        showState("form");
        subjectSelect.focus();
    });
    req(page, "[data-fcc-retry]", HTMLButtonElement).addEventListener("click", load);

    load();
})();
