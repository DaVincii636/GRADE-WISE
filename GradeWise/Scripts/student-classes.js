/// <reference path="gw-globals.d.ts" />
// Student > Enrolled subjects (Views/Student/Classes.cshtml): the signed-in student's official enrollment by term -
// subject, units, section, professor - and their Regular / Irregular status (Docs/Registrar-API.md, section 8.7).
// Read only; each row opens the existing class page with the student's scores and grade.

(function () {
    "use strict";

    var pageEl = document.getElementById("gw-sclasses");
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
        if (!(el instanceof type)) { throw new Error("Enrolled subjects page: " + selector + " is missing."); }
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
        list: page.getAttribute("data-list-url") || "",
        course: page.getAttribute("data-course-url") || ""
    };
    var token = req(document, '#gw-scls-token input[name="__RequestVerificationToken"]', HTMLInputElement).value;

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
            case "notconnected": return "Your enrollment is not connected to the database yet.";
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

    var connectionBanner = req(page, "[data-scls-connection]", HTMLElement);
    var notConnected = false;

    function showNotConnected() {
        notConnected = true;
        connectionBanner.textContent = "";
        connectionBanner.appendChild(make("strong", "", "Not connected to the server yet. "));
        connectionBanner.appendChild(document.createTextNode(
            "Your enrolled subjects cannot be listed until the server side of this page is ready. Your courses and grades are still on My courses."));
        connectionBanner.hidden = false;
    }

    // ================================================================
    // Enrolled subjects: GET ClassList -> { terms: [ { id, name, isCurrent, status, sectionName } ], classes: [...] }
    // Only the signed-in student's own Enrolled records (the server decides).
    // ================================================================
    /** @typedef {{ id: string, name: string, isCurrent: boolean, status: string, sectionName: string }} Term */
    /**
     * @typedef {{ termId: string, subjectCode: string, subjectTitle: string, units: number, sectionName: string,
     *             facultyName: string, classId: string }} EnrolledSubject
     */
    var termSelect = req(page, "#gw-scls-term", HTMLSelectElement);
    var standing = req(page, "[data-scls-standing]", HTMLElement);
    var countText = req(page, "#gw-scls-count", HTMLElement);
    var rowsBody = req(page, "[data-scls-rows]", HTMLElement);
    var errorText = req(page, "[data-scls-error]", HTMLElement);
    var states = all(page, "[data-scls-state]", HTMLElement);
    /** @type {Term[]} */
    var terms = [];
    /** @type {EnrolledSubject[]} */
    var subjects = [];

    /** @param {string} name */
    function showState(name) {
        states.forEach(function (el) { el.hidden = el.getAttribute("data-scls-state") !== name; });
    }

    function render() {
        var term = terms.filter(function (t) { return t.id === termSelect.value; })[0] || null;
        standing.textContent = "";
        if (term && term.status) {
            standing.appendChild(make("span", "gw-badge gw-renr-kind " + (term.status === "Regular" ? "gw-renr-kind-regular" : "gw-renr-kind-irregular"), term.status));
            standing.appendChild(document.createTextNode(term.status === "Regular"
                ? " You follow " + (term.sectionName || "one section") + " for every subject this term."
                : " Your section is set per subject."));
        }
        standing.hidden = !(term && term.status);
        var rows = subjects.filter(function (s) { return !term || s.termId === term.id; });
        if (!rows.length) {
            showState("empty");
            countText.textContent = "";
            return;
        }
        rowsBody.textContent = "";
        rows.forEach(function (s) {
            var tr = document.createElement("tr");
            var subj = make("td", "gw-catalog-name");
            subj.appendChild(make("code", "gw-acct-id", s.subjectCode));
            if (s.subjectTitle) { subj.appendChild(make("span", "gw-renr-subject-title", s.subjectTitle)); }
            subj.appendChild(make("span", "gw-catalog-phone-line", unitsText(s.units) + " " + plural(s.units, "unit", "units") + " " + DOT + " " + (s.facultyName || "Professor not assigned yet")));
            tr.appendChild(subj);
            tr.appendChild(make("td", "gw-catalog-num gw-fcls-wide", unitsText(s.units)));
            tr.appendChild(make("td", "gw-fcls-section", s.sectionName || DASH));
            tr.appendChild(make("td", "gw-fcls-wide", s.facultyName || DASH));
            var act = make("td", "gw-catalog-actions");
            if (s.classId) {
                var a = document.createElement("a");
                a.className = "gw-btn gw-btn-small";
                a.href = urls.course + "/" + encodeURIComponent(s.classId);
                a.textContent = "Open";
                a.setAttribute("aria-label", "Open " + s.subjectCode);
                act.appendChild(a);
            } else {
                // enrolled before the professor opened the class: it appears here as soon as it exists
                act.appendChild(make("span", "gw-badge gw-catalog-off", "Class not open yet"));
            }
            tr.appendChild(act);
            rowsBody.appendChild(tr);
        });
        showState("table");
        var units = rows.reduce(function (n, s) { return n + s.units; }, 0);
        countText.textContent = rows.length + " " + plural(rows.length, "subject", "subjects") + ", " + unitsText(units) + " " + plural(units, "unit", "units") + ".";
    }

    function load() {
        showState("loading");
        termSelect.disabled = true;
        callServer(urls.list, null).then(function (data) {
            var t = prop(data, "terms"), c = prop(data, "classes");
            if (!Array.isArray(t) || !Array.isArray(c)) { throw problem("badresponse"); }
            terms = [];
            t.forEach(function (raw) {
                var id = str(prop(raw, "id")), name = str(prop(raw, "name")).trim();
                var status = str(prop(raw, "status"));
                if (id && name) {
                    terms.push({ id: id, name: name, isCurrent: prop(raw, "isCurrent") === true,
                        status: status === "Regular" || status === "Irregular" ? status : "", sectionName: str(prop(raw, "sectionName")).trim() });
                }
            });
            subjects = [];
            c.forEach(function (raw) {
                var code = str(prop(raw, "subjectCode")).trim();
                if (!code) { return; }
                subjects.push({ termId: str(prop(raw, "termId")), subjectCode: code, subjectTitle: str(prop(raw, "subjectTitle")).trim(),
                    units: num(prop(raw, "units")), sectionName: str(prop(raw, "sectionName")).trim(),
                    facultyName: str(prop(raw, "facultyName")).trim(), classId: str(prop(raw, "classId")) });
            });
            subjects.sort(function (a, b) { return a.subjectCode.localeCompare(b.subjectCode); });
            termSelect.textContent = "";
            if (!terms.length) {
                termSelect.appendChild(new Option("No terms yet", ""));
                showState("empty");
                return;
            }
            terms.forEach(function (x) { termSelect.appendChild(new Option(x.name + (x.isCurrent ? " (current)" : ""), x.id)); });
            var current = terms.filter(function (x) { return x.isCurrent; })[0] || terms[0];
            termSelect.value = current.id;
            termSelect.disabled = terms.length < 2;
            render();
        }).catch(function (err) {
            var p = asProblem(err);
            if (p.kind === "notconnected") { showNotConnected(); }
            termSelect.textContent = "";
            termSelect.appendChild(new Option("Terms not available", ""));
            errorText.textContent = problemText(p);
            showState("error");
        });
    }

    termSelect.addEventListener("change", render);
    req(page, "[data-scls-retry]", HTMLButtonElement).addEventListener("click", load);

    load();
})();
