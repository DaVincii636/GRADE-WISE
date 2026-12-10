/// <reference path="gw-globals.d.ts" />
// Admin > Sections (Views/Admin/Sections.cshtml): the official sections of each academic term
// (Docs/Registrar-API.md, section 6). Picks a term, lists its sections, adds / edits one at a time through a dialog
// (Program, Year Level, Name, Capacity), deletes an unused one, and shows one section's subjects and classes read-only.
// Nothing is kept in the browser: "saved" or "deleted" is shown only after the server says so.

(function () {
    "use strict";

    var pageEl = document.getElementById("gw-sections");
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
        if (!(el instanceof type)) { throw new Error("Sections page: " + selector + " is missing."); }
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

    /**
     * @param {string} text
     * @param {string} className
     * @param {string} attr
     * @param {string} value
     * @param {string} label
     * @returns {HTMLButtonElement}
     */
    function button(text, className, attr, value, label) {
        var b = document.createElement("button");
        b.type = "button";
        b.className = className;
        b.textContent = text;
        b.setAttribute(attr, value);
        b.setAttribute("aria-label", label);
        return b;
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

    /** @param {number} n  1 -> "1st", 2 -> "2nd", 11 -> "11th" */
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
    function yearText(n) { return ordinal(n) + " year"; }

    // ---------- server (same conventions as the other Admin pages) ----------
    var urls = {
        terms: page.getAttribute("data-terms-url") || "",
        programs: page.getAttribute("data-programs-url") || "",
        list: page.getAttribute("data-list-url") || "",
        detail: page.getAttribute("data-detail-url") || "",
        save: page.getAttribute("data-save-url") || "",
        remove: page.getAttribute("data-delete-url") || ""
    };
    var token = req(document, '#gw-sec-token input[name="__RequestVerificationToken"]', HTMLInputElement).value;

    /**
     * @param {string} base
     * @param {string} name
     * @param {string} value
     */
    function withQuery(base, name, value) {
        return base ? base + (base.indexOf("?") === -1 ? "?" : "&") + name + "=" + encodeURIComponent(value) : "";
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
            case "notconnected": return "Sections are not connected to the database yet.";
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

    var connectionBanner = req(page, "[data-sec-connection]", HTMLElement);
    var notConnected = false;

    function showNotConnected() {
        notConnected = true;
        connectionBanner.textContent = "";
        connectionBanner.appendChild(make("strong", "", "Not connected to the server yet. "));
        connectionBanner.appendChild(document.createTextNode(
            "Sections cannot be listed, added, changed or deleted until the server side of this page is ready. Nothing on this page has been saved."));
        connectionBanner.hidden = false;
    }

    // ================================================================
    // Data read from the server
    // ================================================================
    /** @typedef {{ id: string, name: string, isCurrent: boolean, isOpen: boolean }} Term */
    /** @typedef {{ code: string, name: string, yearLevels: number, isActive: boolean }} Program */
    /**
     * @typedef {{ id: string, termId: string, name: string, programCode: string, yearLevel: number, capacity: number,
     *             regularCount: number, enrolledCount: number, enrollmentCount: number, classCount: number,
     *             largestSubject: number, largestSubjectCode: string, search: string }} Section
     */

    /** @param {unknown} raw @returns {Term | null} */
    function readTerm(raw) {
        var id = str(prop(raw, "id"));
        var name = str(prop(raw, "name")).trim();
        if (!id || !name) { return null; }
        return { id: id, name: name, isCurrent: prop(raw, "isCurrent") === true, isOpen: prop(raw, "isOpen") === true };
    }

    /** @param {unknown} raw @returns {Program | null} */
    function readProgram(raw) {
        var code = str(prop(raw, "code")).trim();
        if (!code) { return null; }
        return {
            code: code,
            name: str(prop(raw, "name")).trim(),
            yearLevels: Math.max(0, Math.floor(num(prop(raw, "yearLevels")))),
            isActive: prop(raw, "isActive") !== false
        };
    }

    /** @param {unknown} raw @returns {Section | null} */
    function readSection(raw) {
        var id = str(prop(raw, "id"));
        var name = str(prop(raw, "name")).trim();
        if (!id || !name) { return null; }
        var programCode = str(prop(raw, "programCode")).trim();
        return {
            id: id,
            termId: str(prop(raw, "termId")),
            name: name,
            programCode: programCode,
            yearLevel: num(prop(raw, "yearLevel")),
            capacity: num(prop(raw, "capacity")),
            regularCount: num(prop(raw, "regularCount")),
            enrolledCount: num(prop(raw, "enrolledCount")),
            enrollmentCount: num(prop(raw, "enrollmentCount")),
            classCount: num(prop(raw, "classCount")),
            largestSubject: num(prop(raw, "largestSubject")),
            largestSubjectCode: str(prop(raw, "largestSubjectCode")).trim(),
            search: (name + " " + programCode).toLowerCase()
        };
    }

    /** Anything that uses the section: classes, enrollment rows (any status) or Regular students. @param {Section} s */
    function inUse(s) { return s.classCount > 0 || s.enrollmentCount > 0 || s.enrolledCount > 0 || s.regularCount > 0; }

    /** @type {Term[]} */
    var terms = [];
    /** @type {Program[] | null} null until loaded */
    var programs = null;
    /** @type {Section[]} sections of the chosen term */
    var sections = [];
    /** @type {Term | null} */
    var term = null;
    var listLoaded = false;

    // ================================================================
    // Term picker and the list
    // ================================================================
    var termSelect = req(page, "#gw-sec-term", HTMLSelectElement);
    var termNote = req(page, "[data-sec-term-note]", HTMLElement);
    var addBtn = req(page, "[data-sec-open-add]", HTMLButtonElement);
    var rowsBody = req(page, "[data-sec-rows]", HTMLElement);
    var listError = req(page, "[data-sec-list-error]", HTMLElement);
    var errorTitle = req(page, "[data-sec-error-title]", HTMLElement);
    var loadingText = req(page, "[data-sec-loading-text]", HTMLElement);
    var emptyHint = req(page, "[data-sec-empty-hint]", HTMLElement);
    var EMPTY_HINT = emptyHint.innerHTML;
    var searchInput = req(page, "#gw-sec-search", HTMLInputElement);
    var countText = req(page, "#gw-sec-count", HTMLElement);
    var states = all(page, "[data-sec-state]", HTMLElement);
    /** what "Try again" retries */
    var retry = function () { loadTerms(); };

    /** @param {string} name */
    function showState(name) {
        states.forEach(function (el) { el.hidden = el.getAttribute("data-sec-state") !== name; });
    }

    /** Add needs: a chosen term that is open, and the list of that term loaded. */
    function updateAddButton() {
        addBtn.disabled = !(term && term.isOpen && listLoaded);
        addBtn.title = term && !term.isOpen ? "Sections can only be added to the current or a future term." : "";
    }

    function updateTermNote() {
        if (term && !term.isOpen) {
            termNote.textContent = term.name + " has ended. Its sections can be viewed but not added, changed or deleted.";
            termNote.hidden = false;
        } else {
            termNote.textContent = "";
            termNote.hidden = true;
        }
    }

    /** @param {Term} t */
    function termLabel(t) { return t.name + (t.isCurrent ? " (current)" : t.isOpen ? "" : " (ended)"); }

    function loadTerms() {
        retry = function () { loadTerms(); };
        loadingText.textContent = "Loading academic terms\u2026";
        showState("loading");
        countText.textContent = "";
        termSelect.disabled = true;
        searchInput.disabled = true;
        listLoaded = false;
        updateAddButton();
        return callServer(urls.terms, null).then(function (data) {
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
                term = null;
                updateTermNote();
                showState("noterms");
                return;
            }
            terms.forEach(function (t) { termSelect.appendChild(new Option(termLabel(t), t.id)); });
            // the current term, else the first open one, else the first in the list
            var start = terms.filter(function (t) { return t.isCurrent; })[0]
                || terms.filter(function (t) { return t.isOpen; })[0]
                || terms[0];
            termSelect.value = start.id;
            termSelect.disabled = false;
            chooseTerm(start);
        }).catch(function (err) {
            // .catch (not a second .then argument), so an answer this page cannot read is reported too
            var p = asProblem(err);
            if (p.kind === "notconnected") { showNotConnected(); }
            termSelect.textContent = "";
            termSelect.appendChild(new Option("Terms not available", ""));
            errorTitle.textContent = "The academic terms could not be loaded.";
            listError.textContent = " " + problemText(p);
            showState("error");
        });
    }

    /** @param {Term} t */
    function chooseTerm(t) {
        term = t;
        sections = [];
        updateTermNote();
        loadList();
    }

    function renderList() {
        if (!term) { return; }
        if (!sections.length) {
            if (term.isOpen) { emptyHint.innerHTML = EMPTY_HINT; }
            else { emptyHint.textContent = "No sections were added to " + term.name + "."; }
            showState("empty");
            countText.textContent = "";
            return;
        }
        var query = squash(searchInput.value);
        var words = query ? query.split(" ") : [];
        var matches = sections.filter(function (s) {
            return words.every(function (w) { return s.search.indexOf(w) !== -1; });
        });
        if (!matches.length) {
            showState("nomatch");
            countText.textContent = "No sections match " + JSON.stringify(searchInput.value.trim()) + ".";
            return;
        }
        var open = term.isOpen;
        rowsBody.textContent = "";
        matches.forEach(function (s) {
            var tr = document.createElement("tr");
            var nameCell = make("td", "gw-sec-name");
            nameCell.appendChild(make("strong", "", s.name));
            // on phones the program, year level and count columns are hidden and shown under the name instead
            nameCell.appendChild(make("span", "gw-catalog-phone-line",
                s.programCode + " \u00b7 " + yearText(s.yearLevel) + " \u00b7 " + s.enrolledCount + " enrolled"));
            tr.appendChild(nameCell);
            tr.appendChild(make("td", "gw-sec-py", s.programCode));
            tr.appendChild(make("td", "gw-sec-py", yearText(s.yearLevel)));
            tr.appendChild(make("td", "gw-catalog-num", String(s.capacity)));
            tr.appendChild(make("td", "gw-catalog-num gw-catalog-wide", String(s.regularCount)));
            tr.appendChild(make("td", "gw-catalog-num gw-catalog-wide", String(s.enrolledCount)));
            tr.appendChild(make("td", "gw-catalog-num gw-catalog-wide", String(s.classCount)));
            var actions = make("td", "gw-catalog-actions");
            var group = make("div", "gw-sec-actions");
            group.appendChild(button("View", "gw-btn gw-btn-small gw-btn-outline", "data-sec-view", s.id, "View " + s.name));
            if (open) {
                group.appendChild(button("Edit", "gw-btn gw-btn-small gw-btn-outline", "data-sec-edit", s.id, "Edit " + s.name));
                group.appendChild(button("Delete", "gw-btn gw-btn-small gw-btn-outline gw-sec-delete", "data-sec-delete", s.id, "Delete " + s.name));
            }
            actions.appendChild(group);
            tr.appendChild(actions);
            rowsBody.appendChild(tr);
        });
        showState("table");
        countText.textContent = query
            ? matches.length + " of " + sections.length + " " + plural(sections.length, "section", "sections") + " match."
            : sections.length + " " + plural(sections.length, "section", "sections") + " in this term.";
    }

    function loadList() {
        if (!term) { return Promise.resolve(); }
        var chosen = term;
        retry = function () { loadList(); };
        listLoaded = false;
        updateAddButton();
        loadingText.textContent = "Loading sections\u2026";
        showState("loading");
        countText.textContent = "";
        searchInput.disabled = true;
        return callServer(withQuery(urls.list, "termId", chosen.id), null).then(function (data) {
            if (term !== chosen) { return; }   // another term was chosen meanwhile
            var list = prop(data, "sections");
            if (!Array.isArray(list)) { throw problem("badresponse"); }
            /** @type {Section[]} */
            var read = [];
            list.forEach(function (raw) {
                var s = readSection(raw);
                if (s) { read.push(s); }
            });
            // by program, then year level, then name
            read.sort(function (a, b) {
                return a.programCode.localeCompare(b.programCode) || a.yearLevel - b.yearLevel
                    || a.name.localeCompare(b.name, undefined, { numeric: true });
            });
            sections = read;
            listLoaded = true;
            searchInput.disabled = !sections.length;   // nothing to search in an empty list
            updateAddButton();
            renderList();
        }).catch(function (err) {
            if (term !== chosen) { return; }
            var p = asProblem(err);
            if (p.kind === "notconnected") { showNotConnected(); }
            errorTitle.textContent = "The sections could not be loaded.";
            listError.textContent = " " + problemText(p);
            showState("error");
        });
    }

    /** The program list, loaded once when a dialog first needs it. @returns {Promise<Program[]>} */
    function ensurePrograms() {
        if (programs) { return Promise.resolve(programs); }
        return callServer(urls.programs, null).then(function (data) {
            var list = prop(data, "programs");
            if (!Array.isArray(list)) { throw problem("badresponse"); }
            /** @type {Program[]} */
            var read = [];
            list.forEach(function (raw) {
                var p = readProgram(raw);
                if (p) { read.push(p); }
            });
            read.sort(function (a, b) { return a.code.localeCompare(b.code); });
            programs = read;
            return read;
        });
    }

    termSelect.addEventListener("change", function () {
        var t = terms.filter(function (x) { return x.id === termSelect.value; })[0];
        if (t) {
            searchInput.value = "";
            chooseTerm(t);
        }
    });
    searchInput.addEventListener("input", renderList);
    req(page, "[data-sec-clear]", HTMLButtonElement).addEventListener("click", function () {
        searchInput.value = "";
        renderList();
        searchInput.focus();
    });
    req(page, "[data-sec-retry]", HTMLButtonElement).addEventListener("click", function () { retry(); });

    /** @param {string | null} id @returns {Section | null} */
    function sectionById(id) {
        return sections.filter(function (s) { return s.id === id; })[0] || null;
    }

    // ================================================================
    // Add / edit dialog
    // ================================================================
    var modal = req(document, "#gw-sec-modal", HTMLElement);
    var form = req(modal, "#gw-sec-form", HTMLFormElement);
    var titleEl = req(modal, "[data-sec-modal-title]", HTMLElement);
    var formError = req(modal, "[data-sec-form-error]", HTMLElement);
    var saveBtn = req(modal, "[data-sec-save]", HTMLButtonElement);
    var termInput = req(modal, "#sec-term", HTMLInputElement);
    var programSelect = req(modal, "#sec-program", HTMLSelectElement);
    var programHint = req(modal, "#sec-program-hint", HTMLElement);
    var yearSelect = req(modal, "#sec-yearLevel", HTMLSelectElement);
    var nameInput = req(modal, "#sec-name", HTMLInputElement);
    var nameHint = req(modal, "#sec-name-hint", HTMLElement);
    var capacityInput = req(modal, "#sec-capacity", HTMLInputElement);
    var capacityHint = req(modal, "#sec-capacity-hint", HTMLElement);
    /** @type {Record<string, HTMLElement>} */
    var errorEls = {
        programCode: req(modal, "#sec-program-error", HTMLElement),
        yearLevel: req(modal, "#sec-yearLevel-error", HTMLElement),
        name: req(modal, "#sec-name-error", HTMLElement),
        capacity: req(modal, "#sec-capacity-error", HTMLElement)
    };
    /** @type {Record<string, HTMLInputElement | HTMLSelectElement>} */
    var inputs = { programCode: programSelect, yearLevel: yearSelect, name: nameInput, capacity: capacityInput };
    var FIELD_ORDER = ["programCode", "yearLevel", "name", "capacity"];
    var NAME_HINT = nameHint.textContent || "";
    var CAPACITY_HINT = capacityHint.textContent || "";
    var NAME = /^[A-Za-z0-9-]{1,20}$/;
    var DEFAULT_CAPACITY = 50;

    /** @type {Section | null} the section being edited (null = adding) */
    var editing = null;
    /** program and year level cannot change (the section is in use) */
    var placeLocked = false;
    var tried = false;
    var busy = false;

    /** @param {string} code @returns {Program | null} */
    function programByCode(code) {
        return (programs || []).filter(function (p) { return p.code === code; })[0] || null;
    }

    /** Fills the program list: offered programs, plus the section's own program if it is no longer offered. */
    function fillPrograms() {
        programSelect.textContent = "";
        programSelect.appendChild(new Option("Choose a program", ""));
        (programs || []).forEach(function (p) {
            var own = !!editing && editing.programCode === p.code;
            if (!p.isActive && !own) { return; }
            var label = p.code + (p.name ? " - " + p.name : "") + (p.isActive ? "" : " (not offered)");
            programSelect.appendChild(new Option(label, p.code));
        });
        if (editing && !programByCode(editing.programCode)) {
            // a program the list does not know any more: keep showing it
            programSelect.appendChild(new Option(editing.programCode, editing.programCode));
        }
    }

    /** @param {number} keep  the year level to keep selected, if still allowed */
    function fillYears(keep) {
        var p = programByCode(programSelect.value);
        yearSelect.textContent = "";
        var max = p ? p.yearLevels : 0;
        if (editing && placeLocked && !p) { max = editing.yearLevel; }
        if (!programSelect.value || max < 1) {
            yearSelect.appendChild(new Option(programSelect.value ? "No year levels" : "Choose a program first", ""));
            yearSelect.disabled = true;
            return;
        }
        yearSelect.appendChild(new Option("Choose a year level", ""));
        var top = Math.max(max, placeLocked && editing ? editing.yearLevel : 0);
        for (var y = 1; y <= top; y++) { yearSelect.appendChild(new Option(ordinal(y) + " Year", String(y))); }
        yearSelect.value = keep >= 1 && keep <= top ? String(keep) : "";
        yearSelect.disabled = placeLocked;
    }

    /** @returns {{ programCode: string, yearLevel: number, name: string, capacityText: string, capacity: number }} */
    function values() {
        var raw = capacityInput.value.trim();
        return {
            programCode: programSelect.value,
            yearLevel: yearSelect.value ? Number(yearSelect.value) : 0,
            name: nameInput.value.trim().toUpperCase(),
            capacityText: raw,
            capacity: raw === "" ? NaN : Number(raw)
        };
    }

    /** @returns {Record<string, string>} */
    function check() {
        var v = values();
        /** @type {Record<string, string>} */
        var errors = {};
        var p = programByCode(v.programCode);
        if (!v.programCode) { errors.programCode = "Program is required."; }
        else if (!placeLocked && (!p || !p.isActive)) { errors.programCode = "Choose a program that is offered."; }
        if (v.programCode && !placeLocked) {
            if (!v.yearLevel) { errors.yearLevel = "Year Level is required."; }
            else if (p && (v.yearLevel < 1 || v.yearLevel > p.yearLevels)) {
                errors.yearLevel = "Year Level must be between 1 and " + p.yearLevels + " for " + p.code + ".";
            }
        }
        if (!v.name) { errors.name = "Section name is required."; }
        else if (!NAME.test(v.name)) { errors.name = "Section name must be up to 20 letters, numbers or dashes."; }
        else if (v.programCode && sections.some(function (s) {
            return s.programCode === v.programCode && s.name.toUpperCase() === v.name && (!editing || s.id !== editing.id);
        })) {
            errors.name = "A section named " + v.name + " already exists for " + v.programCode + " in this term.";
        }
        var badNumber = capacityInput.validity && capacityInput.validity.badInput;
        if (!v.capacityText && !badNumber) { errors.capacity = "Capacity is required."; }
        else if (badNumber || isNaN(v.capacity) || v.capacity < 1 || v.capacity > 500 || Math.floor(v.capacity) !== v.capacity) {
            errors.capacity = "Capacity must be between 1 and 500.";
        } else if (editing && editing.largestSubject > 0 && v.capacity < editing.largestSubject) {
            errors.capacity = "Capacity cannot be lower than " + editing.largestSubject + ": " + editing.largestSubject + " "
                + plural(editing.largestSubject, "student is", "students are") + " enrolled in "
                + (editing.largestSubjectCode || "one subject") + " in this section.";
        }
        return errors;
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

    /** @param {Section | null} section */
    function openDialog(section) {
        if (!term || !term.isOpen) { return; }
        var chosenTerm = term;
        ensurePrograms().then(function () {
            if (term !== chosenTerm) { return; }
            editing = section;
            placeLocked = !!section && inUse(section);
            tried = false;
            form.reset();
            showErrors({});
            showFormError("");
            saveBtn.disabled = false;
            saveBtn.textContent = "Save Section";
            titleEl.textContent = section ? "Edit section " + section.name : "Add section";
            termInput.value = chosenTerm.name;
            fillPrograms();
            programSelect.disabled = placeLocked;
            programHint.hidden = !placeLocked;
            programHint.textContent = placeLocked ? "The program and year level cannot change: classes or students use this section." : "";
            nameInput.readOnly = false;
            nameHint.textContent = NAME_HINT;
            capacityHint.textContent = CAPACITY_HINT;
            if (section) {
                programSelect.value = section.programCode;
                fillYears(section.yearLevel);
                nameInput.value = section.name;
                capacityInput.value = String(section.capacity);
                if (section.classCount > 0) {
                    // classes keep a copy of the section name, so it cannot change once used
                    nameInput.readOnly = true;
                    nameHint.textContent = "The name cannot change: " + section.classCount + " "
                        + plural(section.classCount, "class uses", "classes use") + " this section.";
                }
                if (section.largestSubject > 0) {
                    capacityHint.textContent = CAPACITY_HINT + " At least " + section.largestSubject + ": "
                        + (section.largestSubjectCode || "one subject") + " has " + section.largestSubject + " enrolled.";
                }
            } else {
                fillYears(0);
                capacityInput.value = String(DEFAULT_CAPACITY);
            }
            var focus = !section ? programSelect : !nameInput.readOnly ? nameInput : capacityInput;
            GW.modal.open(modal, { focus: placeLocked && focus === programSelect ? nameInput : focus });
        }, function (err) {
            var p = asProblem(err);
            if (p.kind === "notconnected") { showNotConnected(); }
            GW.alert({
                title: "Sections cannot be " + (section ? "edited" : "added") + " right now",
                paragraphs: [
                    [{ text: "The list of programs could not be loaded, so the program and year level cannot be chosen." }],
                    [{ text: problemText(p), muted: true }]
                ],
                okText: "OK"
            });
        });
    }

    addBtn.addEventListener("click", function () { openDialog(null); });

    programSelect.addEventListener("change", function () {
        fillYears(values().yearLevel);
        if (tried) { showErrors(check()); }
    });
    [yearSelect, nameInput, capacityInput].forEach(function (input) {
        input.addEventListener(input instanceof HTMLSelectElement ? "change" : "input", function () { if (tried) { showErrors(check()); } });
    });

    form.addEventListener("submit", function (e) {
        e.preventDefault();
        if (busy || !term) { return; }
        tried = true;
        showFormError("");
        var errors = check();
        showErrors(errors);
        var firstBad = FIELD_ORDER.filter(function (k) { return !!errors[k]; })[0];
        if (firstBad) {
            if (notConnected) { showFormError("This section cannot be saved yet: sections are not connected to the database."); }
            inputs[firstBad].focus();
            return;
        }
        var v = values();
        busy = true;
        saveBtn.disabled = true;
        saveBtn.textContent = "Saving...";
        /** @type {Record<string, string>} */
        var fields = {
            termId: term.id,
            name: v.name,
            programCode: v.programCode,
            yearLevel: String(v.yearLevel || (editing ? editing.yearLevel : "")),
            capacity: String(v.capacity)
        };
        if (editing) { fields.id = editing.id; }
        var wasEditing = !!editing;
        callServer(urls.save, fields).then(function (data) {
            if (prop(data, "ok") === true) {
                GW.modal.close(modal);
                GW.toast("success", str(prop(data, "message")) || (v.name + (wasEditing ? " was saved." : " was added.")),
                    { title: wasEditing ? "Section saved" : "Section added" });
                loadList();
                return;
            }
            var serverErrors = readErrors(prop(data, "errors"));
            showErrors(serverErrors);
            var other = serverErrors.termId || serverErrors.id || "";
            showFormError("The section was not saved. " + (other || str(prop(data, "message")) || "Please fix the highlighted fields."));
            var bad = FIELD_ORDER.filter(function (k) { return !!serverErrors[k]; })[0];
            if (bad) { inputs[bad].focus(); }
        }, function (err) {
            var p = asProblem(err);
            if (p.kind === "notconnected") { showNotConnected(); }
            showFormError("The section was not saved. " + problemText(p));
        }).then(function () {
            busy = false;
            saveBtn.disabled = false;
            saveBtn.textContent = "Save Section";
        });
    });

    // ================================================================
    // Delete
    // ================================================================
    /** @param {Section} s */
    function useLines(s) {
        /** @type {string[]} */
        var lines = [];
        if (s.classCount > 0) { lines.push(s.classCount + " " + plural(s.classCount, "class", "classes")); }
        if (s.enrollmentCount > 0) { lines.push(s.enrollmentCount + " " + plural(s.enrollmentCount, "enrollment", "enrollments") + " (including dropped ones)"); }
        else if (s.enrolledCount > 0) { lines.push(s.enrolledCount + " enrolled " + plural(s.enrolledCount, "student", "students")); }
        if (s.regularCount > 0) { lines.push(s.regularCount + " Regular " + plural(s.regularCount, "student", "students")); }
        return lines;
    }

    /** @param {Section} s */
    function deleteSection(s) {
        if (!term || !term.isOpen) { return; }
        if (inUse(s)) {
            GW.alert({
                title: s.name + " cannot be deleted",
                paragraphs: [
                    [{ text: s.name + " has classes, enrollments or Regular students, so it cannot be deleted." }],
                    [{ text: "It has " + useLines(s).join(", ") + ".", muted: true }]
                ],
                okText: "OK"
            });
            return;
        }
        GW.confirm({
            title: "Delete section " + s.name + "?",
            paragraphs: [
                [{ text: s.name, bold: true }, { text: " (" + s.programCode + ", " + yearText(s.yearLevel) + ") will be removed from " }, { text: term.name, bold: true }, { text: "." }],
                [{ text: "It has no classes, enrollments or Regular students. This cannot be undone.", muted: true }]
            ],
            okText: "Delete section",
            tone: "danger"
        }).then(function (ok) {
            if (!ok) { return; }
            callServer(urls.remove, { id: s.id }).then(function (data) {
                if (prop(data, "ok") === true) {
                    GW.toast("success", str(prop(data, "message")) || (s.name + " was deleted."), { title: "Section deleted" });
                    loadList();
                    return;
                }
                var errs = readErrors(prop(data, "errors"));
                GW.alert({
                    title: s.name + " was not deleted",
                    message: errs.id || errs.termId || str(prop(data, "message")) || "The server did not delete the section.",
                    okText: "OK"
                });
                loadList();   // the counts may have changed meanwhile
            }, function (err) {
                var p = asProblem(err);
                if (p.kind === "notconnected") { showNotConnected(); }
                GW.alert({ title: s.name + " was not deleted", message: problemText(p), okText: "OK" });
            });
        });
    }

    // ================================================================
    // View one section (read-only)
    // ================================================================
    var detail = req(document, "#gw-sec-detail", HTMLElement);
    var detailTitle = req(detail, "[data-sec-detail-title]", HTMLElement);
    var detailFacts = req(detail, "[data-sec-detail-facts]", HTMLElement);
    var detailRows = req(detail, "[data-sec-detail-rows]", HTMLElement);
    var detailError = req(detail, "[data-sec-detail-error]", HTMLElement);
    var detailStates = all(detail, "[data-sec-detail-state]", HTMLElement);
    /** which section the open detail is for (answers for another one are ignored) */
    var detailFor = "";

    /** @param {string} name */
    function showDetailState(name) {
        detailStates.forEach(function (el) { el.hidden = el.getAttribute("data-sec-detail-state") !== name; });
    }

    /** @param {Section} s */
    function viewSection(s) {
        detailFor = s.id;
        detailTitle.textContent = "Section " + s.name;
        detailFacts.textContent = (term ? term.name + " \u00b7 " : "") + s.programCode + " \u00b7 " + yearText(s.yearLevel)
            + " \u00b7 capacity " + s.capacity + " per subject \u00b7 " + s.regularCount + " Regular "
            + plural(s.regularCount, "student", "students");
        detailRows.textContent = "";
        showDetailState("loading");
        GW.modal.open(detail, {});
        callServer(withQuery(urls.detail, "sectionId", s.id), null).then(function (data) {
            if (detailFor !== s.id) { return; }
            var list = prop(data, "subjects");
            if (!Array.isArray(list)) { throw problem("badresponse"); }
            /** @type {{ code: string, title: string, enrolled: number, seatsLeft: number, faculty: string, hasClass: boolean }[]} */
            var rows = [];
            list.forEach(function (raw) {
                var code = str(prop(raw, "code")).trim();
                if (!code) { return; }
                var cls = prop(raw, "class");
                var hasClass = !!cls && typeof cls === "object";
                rows.push({
                    code: code,
                    title: str(prop(raw, "title")).trim(),
                    enrolled: num(prop(raw, "enrolled")),
                    seatsLeft: num(prop(raw, "seatsLeft")),
                    faculty: hasClass ? str(prop(prop(cls, "faculty"), "name")).trim() : "",
                    hasClass: hasClass
                });
            });
            rows.sort(function (a, b) { return a.code.localeCompare(b.code); });
            if (!rows.length) { showDetailState("empty"); return; }
            rows.forEach(function (r) {
                var tr = document.createElement("tr");
                var subject = make("td", "gw-catalog-name");
                subject.appendChild(make("code", "gw-acct-id", r.code));
                if (r.title) { subject.appendChild(make("span", "gw-sec-subject-title", r.title)); }
                tr.appendChild(subject);
                tr.appendChild(make("td", "gw-catalog-num", r.enrolled + " / " + s.capacity));
                var cls = make("td");
                if (r.hasClass) { cls.textContent = r.faculty || "Class created"; }
                else { cls.appendChild(make("span", "gw-badge gw-catalog-off", "Waiting for a class")); }
                tr.appendChild(cls);
                detailRows.appendChild(tr);
            });
            showDetailState("table");
        }).catch(function (err) {
            if (detailFor !== s.id) { return; }
            var p = asProblem(err);
            if (p.kind === "notconnected") { showNotConnected(); }
            detailError.textContent = " " + problemText(p);
            showDetailState("error");
        });
    }

    rowsBody.addEventListener("click", function (e) {
        var target = e.target instanceof Element ? e.target.closest("[data-sec-view], [data-sec-edit], [data-sec-delete]") : null;
        if (!target) { return; }
        var s = sectionById(target.getAttribute("data-sec-view") || target.getAttribute("data-sec-edit") || target.getAttribute("data-sec-delete"));
        if (!s) { return; }
        if (target.hasAttribute("data-sec-view")) { viewSection(s); }
        else if (target.hasAttribute("data-sec-edit")) { openDialog(s); }
        else { deleteSection(s); }
    });

    // ---------- start ----------
    loadTerms();
})();
