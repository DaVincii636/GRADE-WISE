/// <reference path="gw-globals.d.ts" />
// Faculty > Class roster (Views/Faculty/Roster.cshtml): the students officially enrolled in one of the professor's
// classes, read only, and the students the Registrar dropped from it (grades kept). Faculty never add or remove students
// in official classes (Docs/Registrar-API.md, sections 8.4 and 8.6).

(function () {
    "use strict";

    var pageEl = document.getElementById("gw-froster");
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
        if (!(el instanceof type)) { throw new Error("Roster page: " + selector + " is missing."); }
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
        roster: page.getAttribute("data-roster-url") || ""
    };
    var token = req(document, '#gw-frs-token input[name="__RequestVerificationToken"]', HTMLInputElement).value;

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
            case "notconnected": return "The official roster is not connected to the database yet.";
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

    var connectionBanner = req(page, "[data-frs-connection]", HTMLElement);
    var notConnected = false;

    function showNotConnected() {
        notConnected = true;
        connectionBanner.textContent = "";
        connectionBanner.appendChild(make("strong", "", "Not connected to the server yet. "));
        connectionBanner.appendChild(document.createTextNode(
            "The official roster cannot be shown until the server side of this page is ready. Scores, categories and appeals still work from the class page."));
        connectionBanner.hidden = false;
    }

    // ================================================================
    // Roster (read only): GET ClassRoster?id= -> { found, class, students, dropped }
    // ================================================================
    /**
     * @typedef {{ studentNo: string, name: string, programCode: string, yearLevel: number, status: string,
     *             enrolledAt: string, search: string }} RosterStudent
     */
    /** @typedef {{ studentNo: string, name: string, droppedAt: string }} DroppedStudent */
    var classId = page.getAttribute("data-class-id") || "";
    var states = all(page, "[data-frs-state]", HTMLElement);
    var listStates = all(page, "[data-frs-list]", HTMLElement);
    var errorText = req(page, "[data-frs-error]", HTMLElement);
    var titleEl = req(page, "[data-frs-title]", HTMLElement);
    var searchInput = req(page, "#gw-frs-search", HTMLInputElement);
    var shownText = req(page, "#gw-frs-shown", HTMLElement);
    var rowsBody = req(page, "[data-frs-rows]", HTMLElement);
    var droppedPanel = req(page, "[data-frs-dropped]", HTMLElement);
    var droppedBody = req(page, "[data-frs-drop-rows]", HTMLElement);
    /** @type {RosterStudent[]} */
    var students = [];

    /** @param {string} name */
    function showState(name) {
        states.forEach(function (el) { el.hidden = el.getAttribute("data-frs-state") !== name; });
    }

    /** @param {string} name */
    function showList(name) {
        listStates.forEach(function (el) { el.hidden = el.getAttribute("data-frs-list") !== name; });
    }

    function renderStudents() {
        if (!students.length) {
            showList("empty");
            shownText.textContent = "";
            searchInput.disabled = true;
            return;
        }
        searchInput.disabled = false;
        var words = squash(searchInput.value).split(" ").filter(Boolean);
        var rows = students.filter(function (s) { return words.every(function (w) { return s.search.indexOf(w) !== -1; }); });
        if (!rows.length) {
            showList("nomatch");
            shownText.textContent = "";
            return;
        }
        rowsBody.textContent = "";
        rows.forEach(function (s) {
            var tr = document.createElement("tr");
            var no = make("td");
            no.appendChild(make("code", "gw-acct-id", s.studentNo));
            tr.appendChild(no);
            var nameCell = make("td", "gw-catalog-name");
            nameCell.appendChild(make("span", "", s.name || DASH));
            nameCell.appendChild(make("span", "gw-catalog-phone-line",
                [s.programCode ? s.programCode + (s.yearLevel ? " " + ordinal(s.yearLevel) + " year" : "") : "", s.status].filter(Boolean).join(" " + DOT + " ")));
            tr.appendChild(nameCell);
            tr.appendChild(make("td", "gw-fcls-wide", s.programCode ? s.programCode + (s.yearLevel ? " " + DOT + " " + yearText(s.yearLevel) : "") : DASH));
            var st = make("td", "gw-fcls-wide");
            if (s.status) { st.appendChild(make("span", "gw-badge gw-renr-kind " + (s.status === "Regular" ? "gw-renr-kind-regular" : "gw-renr-kind-irregular"), s.status)); }
            else { st.textContent = DASH; }
            tr.appendChild(st);
            tr.appendChild(make("td", "gw-fcls-wide gw-renr-date", dateText(s.enrolledAt) || DASH));
            rowsBody.appendChild(tr);
        });
        showList("table");
        shownText.textContent = words.length ? rows.length + " of " + students.length + " shown." : "";
    }

    function load() {
        showState("loading");
        if (!classId) { showState("notfound"); return; }
        callServer(withQuery(urls.roster, { id: classId }), null).then(function (data) {
            if (prop(data, "found") === false) { showState("notfound"); return; }
            var cls = prop(data, "class");
            var list = prop(data, "students");
            var dropped = prop(data, "dropped");
            if (!cls || typeof cls !== "object" || !Array.isArray(list)) { throw problem("badresponse"); }
            var code = str(prop(cls, "subjectCode")).trim();
            var title = str(prop(cls, "subjectTitle")).trim();
            var section = str(prop(cls, "sectionName")).trim();
            titleEl.textContent = (code || "Class") + (section ? " " + DOT + " " + section : "") + " " + DOT + " Roster";
            if (prop(cls, "isLegacy") === true) { showState("legacy"); return; }

            req(page, "[data-frs-subject]", HTMLElement).textContent = code + (title ? " " + DASH + " " + title : "");
            req(page, "[data-frs-section]", HTMLElement).textContent = section || DASH;
            req(page, "[data-frs-term]", HTMLElement).textContent = str(prop(cls, "termName")).trim() || DASH;
            /** @type {RosterStudent[]} */
            var read = [];
            list.forEach(function (raw) {
                var no = str(prop(raw, "studentNo")).trim();
                if (!no) { return; }
                var name = str(prop(raw, "name")).trim();
                var status = str(prop(raw, "status"));
                read.push({
                    studentNo: no, name: name,
                    programCode: str(prop(raw, "programCode")).trim(),
                    yearLevel: num(prop(raw, "yearLevel")),
                    status: status === "Regular" || status === "Irregular" ? status : "",
                    enrolledAt: str(prop(raw, "enrolledAt")),
                    search: (no + " " + name).toLowerCase()
                });
            });
            read.sort(function (a, b) { return a.name.localeCompare(b.name) || a.studentNo.localeCompare(b.studentNo); });
            students = read;
            var capacity = num(prop(cls, "capacity"));
            req(page, "[data-frs-count]", HTMLElement).textContent = students.length + (capacity ? " of " + capacity : "") + " " + plural(students.length, "student", "students");

            // decision 29: name, Student No. and drop date of students dropped from this class only
            droppedBody.textContent = "";
            /** @type {DroppedStudent[]} */
            var gone = [];
            if (Array.isArray(dropped)) {
                dropped.forEach(function (raw) {
                    var no = str(prop(raw, "studentNo")).trim();
                    if (no) { gone.push({ studentNo: no, name: str(prop(raw, "name")).trim(), droppedAt: str(prop(raw, "droppedAt")) }); }
                });
            }
            gone.forEach(function (d) {
                var tr = document.createElement("tr");
                var no = make("td");
                no.appendChild(make("code", "gw-acct-id", d.studentNo));
                tr.appendChild(no);
                tr.appendChild(make("td", "", d.name || DASH));
                tr.appendChild(make("td", "gw-renr-date", dateText(d.droppedAt) || DASH));
                droppedBody.appendChild(tr);
            });
            droppedPanel.hidden = !gone.length;
            renderStudents();
            showState("roster");
        }).catch(function (err) {
            var p = asProblem(err);
            if (p.kind === "notconnected") { showNotConnected(); }
            errorText.textContent = problemText(p);
            showState("error");
        });
    }

    searchInput.addEventListener("input", renderStudents);
    req(page, "[data-frs-retry]", HTMLButtonElement).addEventListener("click", load);

    load();
})();
