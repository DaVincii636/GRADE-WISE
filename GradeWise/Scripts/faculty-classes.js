/// <reference path="gw-globals.d.ts" />
// Faculty > My classes (Views/Faculty/Classes.cshtml): the signed-in professor's classes - official ones (subject +
// section + term) and older ("legacy") courses - with their enrolled counts (Docs/Registrar-API.md, section 8.6).
// Read only; each row opens the existing class page (scores, grades, appeals) or the official roster.

(function () {
    "use strict";

    var pageEl = document.getElementById("gw-fclasses");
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
        if (!(el instanceof type)) { throw new Error("My classes page: " + selector + " is missing."); }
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
        course: page.getAttribute("data-course-url") || "",
        roster: page.getAttribute("data-roster-url") || ""
    };
    var token = req(document, '#gw-fcls-token input[name="__RequestVerificationToken"]', HTMLInputElement).value;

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
            case "notconnected": return "Your classes are not connected to the database yet.";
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

    var connectionBanner = req(page, "[data-fcls-connection]", HTMLElement);
    var notConnected = false;

    function showNotConnected() {
        notConnected = true;
        connectionBanner.textContent = "";
        connectionBanner.appendChild(make("strong", "", "Not connected to the server yet. "));
        connectionBanner.appendChild(document.createTextNode(
            "Your classes cannot be listed until the server side of this page is ready. Your existing courses, scores and appeals are still on My courses."));
        connectionBanner.hidden = false;
    }

    // ================================================================
    // My classes: GET ClassList -> { classes: [ Class + { dropped, isLegacy } ] } (this professor's only)
    // ================================================================
    /**
     * @typedef {{ id: string, termId: string, termName: string, subjectCode: string, subjectTitle: string,
     *             sectionName: string, programCode: string, yearLevel: number, enrolled: number, capacity: number,
     *             dropped: number, isLegacy: boolean, search: string }} FacultyClass
     */
    var termSelect = req(page, "#gw-fcls-term", HTMLSelectElement);
    var searchInput = req(page, "#gw-fcls-search", HTMLInputElement);
    var countText = req(page, "#gw-fcls-count", HTMLElement);
    var rowsBody = req(page, "[data-fcls-rows]", HTMLElement);
    var errorText = req(page, "[data-fcls-error]", HTMLElement);
    var states = all(page, "[data-fcls-state]", HTMLElement);
    /** @type {FacultyClass[]} */
    var classes = [];

    /** @param {string} name */
    function showState(name) {
        states.forEach(function (el) { el.hidden = el.getAttribute("data-fcls-state") !== name; });
    }

    /** @param {unknown} raw @returns {FacultyClass | null} */
    function readClass(raw) {
        var id = str(prop(raw, "id"));
        var code = str(prop(raw, "subjectCode")).trim();
        if (!id || !code) { return null; }
        var title = str(prop(raw, "subjectTitle")).trim();
        var section = str(prop(raw, "sectionName")).trim();
        var termName = str(prop(raw, "termName")).trim();
        return {
            id: id,
            termId: str(prop(raw, "termId")) || termName,
            termName: termName,
            subjectCode: code,
            subjectTitle: title,
            sectionName: section,
            programCode: str(prop(raw, "programCode")).trim(),
            yearLevel: num(prop(raw, "yearLevel")),
            enrolled: num(prop(raw, "enrolled")),
            capacity: num(prop(raw, "capacity")),
            dropped: num(prop(raw, "dropped")),
            isLegacy: prop(raw, "isLegacy") === true,
            search: (code + " " + title + " " + section + " " + termName).toLowerCase()
        };
    }

    /** @param {string} base @param {string} id */
    function pageUrl(base, id) {
        var preview = /(?:^|[?&])preview=1(?:&|$)/.test(window.location.search) ? "?preview=1" : "";
        return base + "/" + encodeURIComponent(id) + preview;
    }

    function render() {
        if (!classes.length) {
            showState("empty");
            countText.textContent = "";
            return;
        }
        var term = termSelect.value;
        var words = squash(searchInput.value).split(" ").filter(Boolean);
        var rows = classes.filter(function (c) {
            return (!term || c.termId === term) && words.every(function (w) { return c.search.indexOf(w) !== -1; });
        });
        if (!rows.length) {
            showState("nomatch");
            countText.textContent = "";
            return;
        }
        rowsBody.textContent = "";
        rows.forEach(function (c) {
            var tr = document.createElement("tr");
            var subj = make("td", "gw-catalog-name");
            subj.appendChild(make("code", "gw-acct-id", c.subjectCode));
            if (c.subjectTitle) { subj.appendChild(make("span", "gw-renr-subject-title", c.subjectTitle)); }
            // on small screens the term and type (and on phones the section) are shown here instead of in their columns
            subj.appendChild(make("span", "gw-catalog-phone-line", [c.sectionName ? c.sectionName : "", c.termName || "No term", c.isLegacy ? "Legacy" : "Official"].filter(Boolean).join(" " + DOT + " ")));
            tr.appendChild(subj);
            var sec = make("td", "gw-fcls-section");
            if (c.sectionName) { sec.textContent = c.sectionName; }
            else { sec.appendChild(make("span", "gw-renr-notset", "No section")); }
            tr.appendChild(sec);
            tr.appendChild(make("td", "gw-fcls-wide", c.termName || DASH));
            var count = make("td", "gw-catalog-num", c.capacity ? c.enrolled + " / " + c.capacity : String(c.enrolled));
            if (c.dropped) { count.appendChild(make("span", "gw-fcls-dropped", c.dropped + " dropped")); }
            tr.appendChild(count);
            var type = make("td", "gw-fcls-wide");
            type.appendChild(make("span", "gw-badge " + (c.isLegacy ? "gw-catalog-off" : "gw-catalog-on"), c.isLegacy ? "Legacy" : "Official"));
            tr.appendChild(type);
            var actions = make("td", "gw-catalog-actions");
            var group = make("div", "gw-sec-actions");
            var open = document.createElement("a");
            open.className = "gw-btn gw-btn-small";
            open.href = urls.course + "/" + encodeURIComponent(c.id);
            open.textContent = "Open";
            open.setAttribute("aria-label", "Open " + c.subjectCode + (c.sectionName ? " " + c.sectionName : ""));
            group.appendChild(open);
            var roster = document.createElement("a");
            roster.className = "gw-btn gw-btn-small gw-btn-outline";
            roster.href = pageUrl(urls.roster, c.id);
            roster.textContent = "Roster";
            roster.setAttribute("aria-label", "Roster of " + c.subjectCode + (c.sectionName ? " " + c.sectionName : ""));
            group.appendChild(roster);
            actions.appendChild(group);
            tr.appendChild(actions);
            rowsBody.appendChild(tr);
        });
        showState("table");
        var enrolled = rows.reduce(function (n, c) { return n + c.enrolled; }, 0);
        countText.textContent = rows.length + " " + plural(rows.length, "class", "classes") + ", " + enrolled + " enrolled " + plural(enrolled, "student", "students") + ".";
    }

    function load() {
        showState("loading");
        termSelect.disabled = true;
        searchInput.disabled = true;
        callServer(urls.list, null).then(function (data) {
            var list = prop(data, "classes");
            if (!Array.isArray(list)) { throw problem("badresponse"); }
            /** @type {FacultyClass[]} */
            var read = [];
            list.forEach(function (raw) {
                var c = readClass(raw);
                if (c) { read.push(c); }
            });
            read.sort(function (a, b) {
                return b.termName.localeCompare(a.termName) || a.subjectCode.localeCompare(b.subjectCode) || a.sectionName.localeCompare(b.sectionName);
            });
            classes = read;
            // the term filter lists the terms the professor has classes in; the current one comes first if the server marks it
            termSelect.textContent = "";
            termSelect.appendChild(new Option("All terms", ""));
            /** @type {Record<string, boolean>} */
            var seen = {};
            classes.forEach(function (c) {
                if (!seen[c.termId]) {
                    seen[c.termId] = true;
                    termSelect.appendChild(new Option(c.termName || "No term", c.termId));
                }
            });
            var current = str(prop(data, "currentTermId"));
            termSelect.value = current && seen[current] ? current : "";
            termSelect.disabled = !classes.length;
            searchInput.disabled = !classes.length;
            render();
        }).catch(function (err) {
            var p = asProblem(err);
            if (p.kind === "notconnected") { showNotConnected(); }
            errorText.textContent = problemText(p);
            showState("error");
        });
    }

    termSelect.addEventListener("change", render);
    searchInput.addEventListener("input", render);
    req(page, "[data-fcls-clear]", HTMLButtonElement).addEventListener("click", function () {
        termSelect.value = "";
        searchInput.value = "";
        render();
    });
    req(page, "[data-fcls-retry]", HTMLButtonElement).addEventListener("click", load);

    load();
})();
