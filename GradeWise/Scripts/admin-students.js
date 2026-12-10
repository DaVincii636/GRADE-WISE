/// <reference path="gw-globals.d.ts" />
// Admin > Students (Views/Admin/Students.cshtml): the academic profile (Program and Year Level) of every student
// account. The list is the same Users records as the Accounts page (Role = Student); accounts are created only on
// Accounts (Add user, Import students), never here. Program and Year Level are changed one student at a time (Edit)
// or for many existing students from a CSV file keyed by Student No. Everything is read from and saved to the server
// through the addresses in the page's data-* attributes (Docs/Registrar-API.md, section 4). Nothing is kept in the
// browser: "saved" / "updated" is shown only after the server says so.

(function () {
    "use strict";

    var pageEl = document.getElementById("gw-students");
    var gwApi = window.GW;
    if (!(pageEl instanceof HTMLElement) || !gwApi) { return; }
    var page = pageEl;
    var GW = gwApi;

    // ---------- small helpers ----------
    /**
     * The element matching a selector, of the given type (throws if the page is missing it).
     * @template {Element} T
     * @param {ParentNode} scope
     * @param {string} selector
     * @param {{ new (): T, prototype: T }} type
     * @returns {T}
     */
    function req(scope, selector, type) {
        var el = scope.querySelector(selector);
        if (!(el instanceof type)) { throw new Error("Students page: " + selector + " is missing."); }
        return el;
    }

    /**
     * Every element matching a selector that is of the given type.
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

    /**
     * @param {number} n
     * @param {string} one
     * @param {string} many
     */
    function plural(n, one, many) { return n === 1 ? one : many; }

    /** @param {number} n */
    function formatCount(n) { return n.toLocaleString("en-US"); }

    var DASH = String.fromCharCode(0x2014);

    // ---------- server ----------
    var urls = {
        list: page.getAttribute("data-list-url") || "",
        options: page.getAttribute("data-options-url") || "",
        profile: page.getAttribute("data-profile-url") || "",
        update: page.getAttribute("data-update-url") || ""
    };
    var token = req(document, '#gw-stu-token input[name="__RequestVerificationToken"]', HTMLInputElement).value;

    /**
     * Why a request did not give a usable answer.
     * @typedef {{ kind: string, status: number }} ServerProblem
     */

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
            case "notconnected": return "Student records are not connected to the database yet.";
            case "network": return "The server could not be reached. Check your connection and try again.";
            case "signedout": return "Your session may have ended. Reload the page and sign in again.";
            case "http": return "The server had a problem (error " + p.status + "). Please try again.";
            default: return "The server sent an answer this page did not understand. Please try again.";
        }
    }

    /**
     * Calls the server and returns its JSON answer.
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
     * Reads a property of a JSON object.
     * @param {unknown} obj
     * @param {string} key
     * @returns {unknown}
     */
    function prop(obj, key) {
        if (obj && typeof obj === "object" && key in obj) { return /** @type {Record<string, unknown>} */ (obj)[key]; }
        return undefined;
    }

    /**
     * Field name -> message, from a server answer.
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

    // ---------- Program and Year Level: the only fields this page changes ----------
    var STUDENT_NO_MAX = 50;
    var MAX_FILE_BYTES = 2 * 1024 * 1024;
    var MAX_ROWS = 1000;
    var BOM = String.fromCharCode(0xFEFF);

    /** @typedef {{ code: string, name: string, yearLevels: number }} ProgramOption */

    /** Offered programs and their year levels, from the server (null until loaded). */
    /** @type {{ programs: ProgramOption[] } | null} */
    var options = null;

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
    function yearLabel(n) { return ordinal(n) + " Year"; }

    /** @param {string} s */
    function squash(s) { return s.toLowerCase().replace(/\s+/g, " ").trim(); }

    /**
     * The offered program for what was typed (a code or a full name, any letter case), or null if none matches.
     * @param {string} text
     * @returns {ProgramOption | null}
     */
    function findProgram(text) {
        if (!options) { return null; }
        var key = squash(text);
        if (!key) { return null; }
        for (var i = 0; i < options.programs.length; i++) {
            var p = options.programs[i];
            if (squash(p.code) === key || squash(p.name) === key) { return p; }
        }
        return null;
    }

    /** @type {Record<string, number>} */
    var YEAR_WORDS = { first: 1, second: 2, third: 3, fourth: 4, fifth: 5, sixth: 6 };

    /**
     * The year level for "1", "1st", "1st Year", "First Year" or "Year 1"; NaN if it is none of these.
     * @param {string} text
     */
    function yearNumber(text) {
        var t = squash(text);
        var m = /^(?:year )?(\d{1,2})(?:st|nd|rd|th)?(?: year)?$/.exec(t);
        if (m) { return parseInt(m[1], 10); }
        m = /^(first|second|third|fourth|fifth|sixth)(?: year)?$/.exec(t);
        if (m) { return YEAR_WORDS[m[1]]; }
        return NaN;
    }

    /**
     * Checks a Program and Year Level. `keepProgram` is the student's current program: it may stay even if it is no
     * longer offered (it just cannot be newly chosen).
     * @param {string} programText
     * @param {string} yearText
     * @param {string} keepProgram
     * @returns {Record<string, string>} field -> message (empty when fine)
     */
    function checkProfile(programText, yearText, keepProgram) {
        /** @type {Record<string, string>} */
        var errors = {};
        var program = findProgram(programText);
        var keeping = !program && !!keepProgram && squash(programText) === squash(keepProgram);
        if (!programText) { errors.program = "Program is required."; }
        else if (!options) { errors.program = "Program cannot be checked: the program list is not available."; }
        else if (!program && !keeping) { errors.program = "Program does not match the available programs."; }

        // year levels belong to the program (1 up to its number of year levels)
        var year = yearNumber(yearText);
        if (!yearText) { errors.yearLevel = "Year Level is required."; }
        else if (!options) { errors.yearLevel = "Year Level cannot be checked: the program list is not available."; }
        else if (isNaN(year)) { errors.yearLevel = "Year Level must be a number, like 1 or 1st Year."; }
        else if (program && (year < 1 || year > program.yearLevels)) {
            errors.yearLevel = "Year Level must be between 1 and " + program.yearLevels + " for " + program.code + ".";
        }
        return errors;
    }

    // ---------- "not connected yet" banner ----------
    var connectionBanner = req(page, "[data-stu-connection]", HTMLElement);
    var notConnected = false;

    function showNotConnected() {
        notConnected = true;
        connectionBanner.textContent = "";
        connectionBanner.appendChild(make("strong", "", "Not connected to the server yet. "));
        connectionBanner.appendChild(document.createTextNode(
            "Student records cannot be listed or updated until the server side of this page is ready. Nothing on this page has been saved. " +
            "Student accounts can still be created and managed on Accounts."));
        connectionBanner.hidden = false;
    }

    // ================================================================
    // Student list: the same Users records as Accounts (Role = Student)
    // ================================================================
    var searchInput = req(page, "#gw-stu-search", HTMLInputElement);
    var showSelect = req(page, "#gw-stu-show", HTMLSelectElement);
    var countText = req(page, "#gw-stu-count", HTMLElement);
    var rowsBody = req(page, "[data-stu-rows]", HTMLElement);
    var moreText = req(page, "[data-stu-more]", HTMLElement);
    var listError = req(page, "[data-stu-list-error]", HTMLElement);
    var nomatchTitle = req(page, "[data-stu-nomatch-title]", HTMLElement);
    var states = all(page, "[data-stu-state]", HTMLElement);
    var SHOW_AT_MOST = 200;

    /**
     * A student account, as the list shows it.
     * @typedef {{ id: string, studentNo: string, fullName: string, email: string, isActive: boolean,
     *             program: string, yearLevel: number, search: string }} ListedStudent
     */
    /** @type {ListedStudent[]} */
    var students = [];
    /** Student numbers (lower case) -> student, for matching CSV rows; null until the list is loaded. */
    /** @type {Record<string, ListedStudent> | null} */
    var byNumber = null;

    /** @param {string} name */
    function showState(name) {
        states.forEach(function (el) { el.hidden = el.getAttribute("data-stu-state") !== name; });
        if (name !== "table") { moreText.hidden = true; }
    }

    /**
     * The complete name, last name first: "Dela Cruz, Juan Santos Jr.". Older accounts that only have FullName show that.
     * @param {unknown} raw
     */
    function completeName(raw) {
        var last = str(prop(raw, "lastName")).trim();
        var first = str(prop(raw, "firstName")).trim();
        var middle = str(prop(raw, "middleName")).trim();
        var suffix = str(prop(raw, "suffix")).trim();
        var given = [first, middle, suffix].filter(Boolean).join(" ");
        if (last && given) { return last + ", " + given; }
        if (last || first) { return [first, middle, last, suffix].filter(Boolean).join(" "); }
        return str(prop(raw, "fullName")).trim();
    }

    /**
     * @param {unknown} raw
     * @returns {ListedStudent | null}
     */
    function readStudent(raw) {
        var id = str(prop(raw, "id")).trim();
        var no = str(prop(raw, "studentNo")).trim();
        if (!id || !no) { return null; }
        var name = completeName(raw);
        var email = str(prop(raw, "email")).trim();
        var year = parseInt(str(prop(raw, "yearLevel")), 10);
        return {
            id: id,
            studentNo: no,
            fullName: name,
            email: email,
            isActive: prop(raw, "isActive") !== false,
            program: str(prop(raw, "programCode")).trim(),
            yearLevel: isNaN(year) ? 0 : year,
            search: (no + " " + name.replace(/,/g, "") + " " + str(prop(raw, "fullName")) + " " + email).toLowerCase()
        };
    }

    /** @param {ListedStudent} s */
    function profileMissing(s) { return !s.program || !s.yearLevel; }

    /** @param {string} code */
    function programTitle(code) {
        if (!options) { return ""; }
        for (var i = 0; i < options.programs.length; i++) {
            if (options.programs[i].code === code) { return options.programs[i].name; }
        }
        return "";
    }

    /** @param {ListedStudent} s */
    function accountBadge(s) {
        return make("span", "gw-status " + (s.isActive ? "gw-status-active" : "gw-status-off"), s.isActive ? "Active" : "Disabled");   // as on Accounts
    }

    function renderList() {
        if (!students.length) {
            showState("empty");
            countText.textContent = "";
            return;
        }
        var query = squash(searchInput.value);
        var words = query ? query.split(" ") : [];
        var onlyMissing = showSelect.value === "missing";
        var matches = students.filter(function (s) {
            return (!onlyMissing || profileMissing(s)) && words.every(function (w) { return s.search.indexOf(w) !== -1; });
        });
        var missingCount = students.filter(profileMissing).length;

        if (!matches.length) {
            nomatchTitle.textContent = onlyMissing && !query
                ? "Every student has a Program and Year Level."
                : "No students match your search.";
            showState("nomatch");
            countText.textContent = query ? "No students match " + JSON.stringify(searchInput.value.trim()) + "." : "";
            return;
        }

        rowsBody.textContent = "";
        matches.slice(0, SHOW_AT_MOST).forEach(function (s) {
            var tr = document.createElement("tr");
            var no = make("td", "gw-stu-cell-no");
            no.appendChild(make("code", "gw-acct-id", s.studentNo));
            tr.appendChild(no);

            var nameCell = make("td", "gw-stu-cell-name");
            nameCell.appendChild(make("span", "gw-stu-name", s.fullName || DASH));
            // on phones the Email and Account columns are folded in here, so nothing is hidden
            nameCell.appendChild(make("span", "gw-stu-phone-email", s.email || DASH));
            var phoneAcct = make("span", "gw-stu-phone-acct");
            phoneAcct.appendChild(accountBadge(s));
            nameCell.appendChild(phoneAcct);
            tr.appendChild(nameCell);

            tr.appendChild(make("td", "gw-stu-cell-email", s.email || DASH));
            var prog = make("td", "gw-stu-cell-program");
            if (s.program) {
                prog.appendChild(make("span", "", s.program));
                var title = programTitle(s.program);
                if (title) { prog.title = title; }
            } else {
                prog.appendChild(make("span", "gw-stu-notset", "Not set"));
            }
            // on phones the Year Level column is folded in here
            var phoneYear = make("span", "gw-stu-phone-year");
            if (s.yearLevel) { phoneYear.textContent = yearLabel(s.yearLevel); }
            else { phoneYear.appendChild(make("span", "gw-stu-notset", "Year not set")); }
            prog.appendChild(phoneYear);
            tr.appendChild(prog);
            var year = make("td", "gw-stu-cell-year");
            if (s.yearLevel) { year.textContent = yearLabel(s.yearLevel); }
            else { year.appendChild(make("span", "gw-stu-notset", "Not set")); }
            tr.appendChild(year);
            var acct = make("td", "gw-stu-cell-acct");
            acct.appendChild(accountBadge(s));
            tr.appendChild(acct);

            var actions = make("td", "gw-stu-cell-actions");
            var edit = document.createElement("button");
            edit.type = "button";
            edit.className = "gw-btn gw-btn-small gw-btn-outline";
            edit.textContent = "Edit";
            edit.setAttribute("aria-label", "Edit Program and Year Level of " + s.studentNo);
            edit.setAttribute("data-stu-edit", s.id);
            actions.appendChild(edit);
            tr.appendChild(actions);
            rowsBody.appendChild(tr);
        });
        showState("table");

        var total = formatCount(students.length) + " " + plural(students.length, "student", "students");
        var missingNote = missingCount ? ", " + formatCount(missingCount) + " without Program or Year Level" : "";
        countText.textContent = query || onlyMissing
            ? formatCount(matches.length) + " of " + total + " shown."
            : total + missingNote + ".";
        moreText.hidden = matches.length <= SHOW_AT_MOST;
        moreText.textContent = "Showing the first " + SHOW_AT_MOST + ". Search by Student No., name or email to find others.";
    }

    function loadList() {
        showState("loading");
        countText.textContent = "";
        searchInput.disabled = true;
        showSelect.disabled = true;
        return callServer(urls.list, null).then(function (data) {
            var list = prop(data, "students");
            if (!Array.isArray(list)) { throw problem("badresponse"); }
            /** @type {ListedStudent[]} */
            var read = [];
            /** @type {Record<string, ListedStudent>} */
            var numbers = {};
            list.forEach(function (raw) {
                var s = readStudent(raw);
                if (s) {
                    read.push(s);
                    numbers[s.studentNo.toLowerCase()] = s;
                }
            });
            read.sort(function (a, b) {
                return a.fullName.localeCompare(b.fullName, undefined, { sensitivity: "base" }) || a.studentNo.localeCompare(b.studentNo);
            });
            students = read;
            byNumber = numbers;
            searchInput.disabled = !students.length;
            showSelect.disabled = !students.length;
            renderList();
        }).catch(function (err) {
            // .catch (not a second .then argument), so an answer this page cannot read is reported too
            var p = asProblem(err);
            if (p.kind === "notconnected") { showNotConnected(); }
            byNumber = null;
            listError.textContent = " " + problemText(p);
            showState("error");
        });
    }

    searchInput.addEventListener("input", renderList);
    showSelect.addEventListener("change", renderList);
    req(page, "[data-stu-clear]", HTMLButtonElement).addEventListener("click", function () {
        searchInput.value = "";
        showSelect.value = "all";
        renderList();
        searchInput.focus();
    });
    req(page, "[data-stu-retry]", HTMLButtonElement).addEventListener("click", function () { loadList(); });

    // ================================================================
    // Programs and year levels
    // ================================================================
    var programSelect = req(document, "#stu-program", HTMLSelectElement);
    var yearSelect = req(document, "#stu-yearLevel", HTMLSelectElement);
    var programsHelp = req(document, "[data-stu-programs]", HTMLElement);
    var yearsHelp = req(document, "[data-stu-years]", HTMLElement);
    var exampleProgram = req(document, "[data-stu-example-program]", HTMLElement);
    var optionsProblem = "";

    /**
     * @param {HTMLSelectElement} select
     * @param {string} firstText
     */
    function resetSelect(select, firstText) {
        select.textContent = "";
        select.appendChild(new Option(firstText, ""));
    }

    /** Fills the CSV help text (the dialog's choices are filled when it opens). */
    function renderOptions() {
        if (!options) {
            programsHelp.textContent = "the program list is not available yet (" + optionsProblem + ")";
            yearsHelp.textContent = "not available yet";
            return;
        }
        var shown = options.programs.slice(0, 8);
        programsHelp.textContent = options.programs.length
            ? "use one of " + shown.map(function (p) { return p.code; }).join(", ") + (options.programs.length > shown.length ? " and others" : "") +
              " (the code or the full name)."
            : "no programs have been added yet. An administrator adds them on the Programs page.";
        yearsHelp.textContent = options.programs.length
            ? "a number from 1 to the program's number of year levels (" +
              shown.map(function (p) { return p.code + ": 1-" + p.yearLevels; }).join(", ") + (options.programs.length > shown.length ? ", ..." : "") +
              "). \"1st Year\" also works."
            : "depends on the program.";
        if (options.programs.length) { exampleProgram.textContent = options.programs[0].code; }
    }

    function loadOptions() {
        return callServer(urls.options, null).then(function (data) {
            var rawPrograms = prop(data, "programs");
            if (!Array.isArray(rawPrograms)) { throw problem("badresponse"); }
            /** @type {ProgramOption[]} */
            var programs = [];
            rawPrograms.forEach(function (p) {
                var code = str(prop(p, "code")).trim();
                var years = parseInt(str(prop(p, "yearLevels")), 10);
                if (code && years > 0) { programs.push({ code: code, name: str(prop(p, "name")).trim(), yearLevels: years }); }
            });
            options = { programs: programs };
            renderOptions();
            if (students.length) { renderList(); }
        }).catch(function (err) {
            var p = asProblem(err);
            if (p.kind === "notconnected") { showNotConnected(); }
            options = null;
            optionsProblem = p.kind === "notconnected" ? "not connected yet" : problemText(p).replace(/\.$/, "");
            renderOptions();
        });
    }

    // ================================================================
    // Edit one student's Program and Year Level
    // ================================================================
    var editModal = req(document, "#gw-stu-edit-modal", HTMLElement);
    var editForm = req(editModal, "#gw-stu-edit-form", HTMLFormElement);
    var editTitle = req(editModal, "[data-stu-edit-title]", HTMLElement);
    var editError = req(editModal, "[data-stu-edit-error]", HTMLElement);
    var editSave = req(editModal, "[data-stu-edit-save]", HTMLButtonElement);
    /** @type {Record<string, HTMLSelectElement>} */
    var editInputs = { program: programSelect, yearLevel: yearSelect };
    /** @type {Record<string, HTMLElement>} */
    var editErrors = {
        program: req(editModal, "#stu-program-error", HTMLElement),
        yearLevel: req(editModal, "#stu-yearLevel-error", HTMLElement)
    };
    /** @type {ListedStudent | null} */
    var editing = null;
    var editTried = false;
    var editBusy = false;

    /** The program choices: the offered programs, plus the student's own program if it is no longer offered. */
    function fillPrograms() {
        if (!options) {
            resetSelect(programSelect, "Not available yet");
            programSelect.disabled = true;
            return;
        }
        resetSelect(programSelect, options.programs.length ? "Choose a program" : "No programs yet");
        options.programs.forEach(function (p) {
            programSelect.appendChild(new Option(p.name ? p.code + " " + DASH + " " + p.name : p.code, p.code));
        });
        if (editing && editing.program && !findProgram(editing.program)) {
            programSelect.appendChild(new Option(editing.program + " (not offered)", editing.program));
        }
        programSelect.disabled = !programSelect.options.length || programSelect.options.length === 1;
    }

    /** Year Level choices follow the chosen program: 1 up to its number of year levels. */
    function fillYears() {
        var program = findProgram(programSelect.value);
        var keep = yearSelect.value;
        var max = program ? program.yearLevels : 0;
        // a program no longer offered: its year levels are not known here, so only the current year is offered
        if (!program && editing && programSelect.value && programSelect.value === editing.program && editing.yearLevel) { max = -1; }
        if (!max) {
            resetSelect(yearSelect, options ? "Choose a program first" : "Not available yet");
            yearSelect.disabled = true;
            return;
        }
        resetSelect(yearSelect, "Choose a year level");
        if (max === -1 && editing) {
            yearSelect.appendChild(new Option(yearLabel(editing.yearLevel), String(editing.yearLevel)));
        } else {
            for (var n = 1; n <= max; n++) { yearSelect.appendChild(new Option(yearLabel(n), String(n))); }
        }
        yearSelect.disabled = false;
        if (keep && Array.prototype.some.call(yearSelect.options, function (/** @type {HTMLOptionElement} */ o) { return o.value === keep; })) {
            yearSelect.value = keep;
        }
    }

    /** @param {Record<string, string>} errors */
    function showEditErrors(errors) {
        Object.keys(editInputs).forEach(function (k) {
            var msg = errors[k] || "";
            editErrors[k].textContent = msg;
            editErrors[k].hidden = !msg;
            editInputs[k].classList.toggle("gw-input-bad", !!msg);
            editInputs[k].setAttribute("aria-invalid", msg ? "true" : "false");
        });
    }

    /** @param {string} text */
    function showEditAlert(text) {
        editError.textContent = text;
        editError.hidden = !text;
    }

    function checkEdit() {
        return checkProfile(programSelect.value, yearSelect.value, editing ? editing.program : "");
    }

    /** @param {ListedStudent} s */
    function openEdit(s) {
        editing = s;
        editTried = false;
        editForm.reset();
        showEditErrors({});
        showEditAlert(options ? "" : "The program list could not be loaded (" + (optionsProblem || "not available") + "), so Program and Year Level cannot be changed right now.");
        editTitle.textContent = "Program and Year Level " + DASH + " " + s.studentNo;
        req(editModal, "[data-stu-id-no]", HTMLElement).textContent = s.studentNo;
        req(editModal, "[data-stu-id-name]", HTMLElement).textContent = s.fullName || DASH;
        req(editModal, "[data-stu-id-email]", HTMLElement).textContent = s.email || DASH;
        var acct = req(editModal, "[data-stu-id-acct]", HTMLElement);
        acct.textContent = "";
        acct.appendChild(accountBadge(s));
        fillPrograms();
        programSelect.value = s.program;
        if (programSelect.value !== s.program) { programSelect.value = ""; }
        fillYears();
        yearSelect.value = s.yearLevel && !yearSelect.disabled ? String(s.yearLevel) : "";
        editSave.disabled = !options || editBusy;
        GW.modal.open(editModal, { focus: programSelect.disabled ? req(editModal, ".gw-modal-close", HTMLButtonElement) : programSelect });
    }

    rowsBody.addEventListener("click", function (e) {
        var target = e.target instanceof Element ? e.target.closest("[data-stu-edit]") : null;
        if (!target) { return; }
        var id = target.getAttribute("data-stu-edit");
        var s = students.filter(function (x) { return x.id === id; })[0];
        if (s) { openEdit(s); }
    });

    programSelect.addEventListener("change", function () {
        fillYears();
        if (editTried) { showEditErrors(checkEdit()); }
    });
    yearSelect.addEventListener("change", function () { if (editTried) { showEditErrors(checkEdit()); } });

    editForm.addEventListener("submit", function (e) {
        e.preventDefault();
        if (editBusy || !editing) { return; }
        editTried = true;
        showEditAlert("");
        var errors = checkEdit();
        showEditErrors(errors);
        if (errors.program || errors.yearLevel) {
            (errors.program ? programSelect : yearSelect).focus();
            return;
        }
        var s = editing;
        var program = programSelect.value;
        var year = yearSelect.value;
        if (program === s.program && Number(year) === s.yearLevel) {
            GW.modal.close(editModal);
            GW.toast("success", "Nothing changed for " + s.studentNo + ".", { title: "No changes" });
            return;
        }
        editBusy = true;
        editSave.disabled = true;
        editSave.textContent = "Saving...";
        callServer(urls.profile, { id: s.id, program: program, yearLevel: year }).then(function (data) {
            if (prop(data, "ok") === true) {
                GW.modal.close(editModal);
                GW.toast("success", str(prop(data, "message")) || ("Program and Year Level saved for " + s.studentNo + "."), { title: "Student updated" });
                loadList();
                return;
            }
            var serverErrors = readErrors(prop(data, "errors"));
            showEditErrors(serverErrors);
            showEditAlert("Nothing was saved. " + (serverErrors.id || str(prop(data, "message")) || "Please fix the highlighted fields."));
        }).catch(function (err) {
            var p = asProblem(err);
            if (p.kind === "notconnected") { showNotConnected(); }
            showEditAlert("Nothing was saved. " + problemText(p));
        }).then(function () {
            editBusy = false;
            editSave.disabled = !options;
            editSave.textContent = "Save";
        });
    });

    // ================================================================
    // Update Program and Year Level from a CSV file (existing student accounts only)
    // ================================================================
    var FIELDS = [
        { key: "studentNo", label: "Student No." },
        { key: "program", label: "Program" },
        { key: "yearLevel", label: "Year Level" }
    ];
    var importModal = req(document, "#gw-stu-import-modal", HTMLElement);
    var fileInput = req(importModal, "#gw-stu-file", HTMLInputElement);
    var dropZone = req(importModal, "[data-stu-drop]", HTMLElement);
    var fileError = req(importModal, "[data-stu-file-error]", HTMLElement);
    var fileName = req(importModal, "[data-stu-file-name]", HTMLElement);
    var fileSize = req(importModal, "[data-stu-file-size]", HTMLElement);
    var reviewMessage = req(importModal, "[data-stu-review-message]", HTMLElement);
    var onlyErrors = req(importModal, "[data-stu-only-errors]", HTMLInputElement);
    var previewBody = req(importModal, "[data-stu-preview-rows]", HTMLElement);
    var resultBox = req(importModal, "[data-stu-result]", HTMLElement);
    var runBtn = req(importModal, "[data-stu-import-run]", HTMLButtonElement);
    var cancelBtn = req(importModal, "[data-stu-import-cancel]", HTMLButtonElement);
    var doneBtn = req(importModal, "[data-stu-import-done]", HTMLButtonElement);
    var phases = all(importModal, "[data-stu-phase]", HTMLElement);
    var stepItems = all(importModal, "[data-stu-step]", HTMLElement);

    /**
     * One row of the uploaded file.
     * @typedef {{ row: number, values: { studentNo: string, program: string, yearLevel: string },
     *             student: ListedStudent | null, errors: Record<string, string> }} ImportRecord
     */
    /** @type {ImportRecord[]} */
    var records = [];
    var importing = false;

    /** @param {string} name */
    function showPhase(name) {
        phases.forEach(function (el) { el.hidden = el.getAttribute("data-stu-phase") !== name; });
    }

    /**
     * Marks the steps before `current` as done and `current` as the one to do now (6 = all done).
     * @param {number} current
     */
    function setStep(current) {
        stepItems.forEach(function (li) {
            var n = parseInt(li.getAttribute("data-stu-step") || "0", 10);
            li.classList.toggle("gw-stu-step-done", n < current);
            li.classList.toggle("gw-stu-step-now", n === current);
            if (n === current) { li.setAttribute("aria-current", "step"); } else { li.removeAttribute("aria-current"); }
        });
    }

    /** @param {string} text  "" hides the message */
    function showFileError(text) {
        fileError.textContent = text;
        fileError.hidden = !text;
    }

    /**
     * @param {HTMLElement} box
     * @param {string} tone  "ok" | "warn" | "error"
     * @param {string} title
     * @param {string} text
     */
    function setAlert(box, tone, title, text) {
        box.className = "gw-alert" + (tone === "ok" ? " gw-alert-ok" : tone === "warn" ? " gw-alert-warn" : "");
        box.textContent = "";
        if (title) { box.appendChild(make("strong", "", title + " ")); }
        box.appendChild(document.createTextNode(text));
        box.hidden = false;
    }

    function resetImport() {
        records = [];
        fileInput.value = "";
        showFileError("");
        previewBody.textContent = "";
        reviewMessage.hidden = true;
        onlyErrors.checked = false;
        runBtn.hidden = true;
        runBtn.disabled = true;
        doneBtn.hidden = true;
        cancelBtn.hidden = false;
        showPhase("prepare");
        setStep(1);
    }

    req(page, "[data-stu-open-import]", HTMLButtonElement).addEventListener("click", function () {
        if (!importing) { resetImport(); }
        GW.modal.open(importModal, { focus: req(importModal, "[data-stu-template]", HTMLButtonElement) });
    });

    // ----- step 1: the template -----
    var TEMPLATE_HEADER = FIELDS.map(function (f) { return f.label; }).join(",");
    req(importModal, "[data-stu-template]", HTMLButtonElement).addEventListener("click", function () {
        // A byte-order mark first, so Excel opens the file as UTF-8.
        var blob = new Blob([BOM + TEMPLATE_HEADER + "\r\n"], { type: "text/csv;charset=utf-8" });
        var link = document.createElement("a");
        link.href = URL.createObjectURL(blob);
        link.download = "student-program-year-template.csv";
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        setTimeout(function () { URL.revokeObjectURL(link.href); }, 1000);
        setStep(2);
    });

    // ----- step 3: choosing / dropping a file -----
    fileInput.addEventListener("change", function () {
        var files = fileInput.files;
        if (files && files.length) { readFile(files[0]); }
    });

    ["dragenter", "dragover"].forEach(function (type) {
        dropZone.addEventListener(type, function (e) {
            e.preventDefault();
            dropZone.classList.add("gw-stu-drop-over");
        });
    });
    ["dragleave", "drop"].forEach(function (type) {
        dropZone.addEventListener(type, function () { dropZone.classList.remove("gw-stu-drop-over"); });
    });
    dropZone.addEventListener("drop", function (e) {
        e.preventDefault();
        var files = e.dataTransfer ? e.dataTransfer.files : null;
        if (!files || !files.length) { return; }
        if (files.length > 1) {
            showFileError("Drop one file at a time.");
            return;
        }
        readFile(files[0]);
    });
    // a file dropped next to the box should not open in the browser and leave the page
    importModal.addEventListener("dragover", function (e) { e.preventDefault(); });
    importModal.addEventListener("drop", function (e) { e.preventDefault(); });

    req(importModal, "[data-stu-replace]", HTMLButtonElement).addEventListener("click", function () {
        fileInput.value = "";
        fileInput.click();
    });
    req(importModal, "[data-stu-remove]", HTMLButtonElement).addEventListener("click", function () {
        resetImport();
        setStep(3);
        fileInput.focus();
    });

    /** @param {number} bytes */
    function sizeText(bytes) {
        if (bytes < 1024) { return bytes + " bytes"; }
        if (bytes < 1024 * 1024) { return Math.round(bytes / 1024) + " KB"; }
        return (bytes / (1024 * 1024)).toFixed(1) + " MB";
    }

    /**
     * Reads the chosen file, checks every row, and shows the preview. Nothing is sent to the server here.
     * @param {File} file
     */
    function readFile(file) {
        showFileError("");
        if (!/\.csv$/i.test(file.name)) {
            showPhase("prepare");
            showFileError("\"" + file.name + "\" is not a CSV file. Choose a .csv file (in Excel: File > Save As > CSV UTF-8).");
            return;
        }
        if (file.size === 0) {
            showPhase("prepare");
            showFileError("\"" + file.name + "\" is empty. Fill out the template and save it again.");
            return;
        }
        if (file.size > MAX_FILE_BYTES) {
            showPhase("prepare");
            showFileError("\"" + file.name + "\" is too large (" + sizeText(file.size) + "). The limit is 2 MB. Split it into smaller files.");
            return;
        }
        file.text().then(function (text) {
            var result = buildRecords(parseCsv(text));
            if (typeof result === "string") {
                showPhase("prepare");
                setStep(3);
                showFileError(result);
                fileInput.value = "";
                return;
            }
            records = result;
            fileName.textContent = file.name;
            fileSize.textContent = "(" + sizeText(file.size) + ")";
            renderReview(null);
        }, function () {
            showPhase("prepare");
            showFileError("\"" + file.name + "\" could not be read. Save it again as CSV and try once more.");
        });
    }

    /**
     * Splits CSV text into rows of cells (quoted cells may hold commas, quotes and line breaks).
     * @param {string} text
     * @returns {string[][]}
     */
    function parseCsv(text) {
        /** @type {string[][]} */
        var out = [];
        /** @type {string[]} */
        var row = [];
        var cell = "", quoted = false;
        if (text.charAt(0) === BOM) { text = text.slice(1); }
        for (var i = 0; i < text.length; i++) {
            var c = text.charAt(i);
            if (quoted) {
                if (c === '"') {
                    if (text.charAt(i + 1) === '"') { cell += '"'; i++; } else { quoted = false; }
                } else { cell += c; }
            } else if (c === '"') { quoted = true; }
            else if (c === ",") { row.push(cell); cell = ""; }
            else if (c === "\n" || c === "\r") {
                if (c === "\r" && text.charAt(i + 1) === "\n") { i++; }
                row.push(cell); out.push(row); row = []; cell = "";
            } else { cell += c; }
        }
        if (cell !== "" || row.length) { row.push(cell); out.push(row); }
        return out;
    }

    /** @param {string} s  a column name, compared without case, spaces or punctuation */
    function columnKey(s) { return s.toLowerCase().replace(/[^a-z0-9]/g, ""); }

    /**
     * Turns the file's rows into records and checks each one.
     * @param {string[][]} rows
     * @returns {ImportRecord[] | string} the records, or why the file cannot be used
     */
    function buildRecords(rows) {
        /** @param {string[]} r */
        function blank(r) { return r.every(function (c) { return !c.trim(); }); }

        var headerAt = -1;
        for (var h = 0; h < rows.length; h++) {
            if (!blank(rows[h])) { headerAt = h; break; }
        }
        if (headerAt === -1) { return "The file has nothing in it. Fill out the template and save it again."; }

        // which column holds which field (other columns are ignored)
        var header = rows[headerAt].map(function (c) { return columnKey(c); });
        /** @type {Record<string, number>} */
        var column = {};
        /** @type {string[]} */
        var missing = [];
        FIELDS.forEach(function (f) {
            var at = header.indexOf(columnKey(f.label));
            if (at === -1) { missing.push(f.label); } else { column[f.key] = at; }
        });
        if (missing.length === FIELDS.length) {
            return "The first row of the file must be the column names (" + TEMPLATE_HEADER.split(",").join(", ") +
                "). Download the template and copy your students into it.";
        }
        if (missing.length) {
            return "The file is missing " + plural(missing.length, "this column", "these columns") + ": " + missing.join(", ") +
                ". Use the template so the first row has Student No., Program and Year Level.";
        }

        /** @type {ImportRecord[]} */
        var out = [];
        for (var i = headerAt + 1; i < rows.length; i++) {
            var cells = rows[i];
            if (blank(cells)) { continue; }
            /** @param {string} key */
            var cellOf = function (key) { return (cells[column[key]] || "").trim(); };
            out.push({
                row: i + 1,
                values: { studentNo: cellOf("studentNo"), program: cellOf("program"), yearLevel: cellOf("yearLevel") },
                student: null,
                errors: {}
            });
        }
        if (!out.length) { return "The file has no students in it. Add one student per row under the column names."; }
        if (out.length > MAX_ROWS) {
            return "The file has " + formatCount(out.length) + " students. Update up to " + formatCount(MAX_ROWS) + " at a time: split the file.";
        }
        checkRecords(out);
        return out;
    }

    /**
     * Checks every record: an existing student account, a valid Program and Year Level, and no Student No. twice.
     * @param {ImportRecord[]} list
     */
    function checkRecords(list) {
        /** @type {Record<string, number[]>} */
        var rowsByNumber = {};
        list.forEach(function (r) {
            var no = r.values.studentNo;
            r.student = byNumber && no ? (byNumber[no.toLowerCase()] || null) : null;
            r.errors = checkProfile(r.values.program, r.values.yearLevel, r.student ? r.student.program : "");
            if (!no) { r.errors.studentNo = "Student Number is required."; }
            else if (no.length > STUDENT_NO_MAX) { r.errors.studentNo = "Student Number is too long."; }
            else if (!byNumber) { r.errors.studentNo = "Student Number cannot be checked: the student list is not available."; }
            else if (!r.student) { r.errors.studentNo = "No student account has the Student Number " + no + ". Create it on Accounts first."; }
            if (no) { (rowsByNumber[no.toLowerCase()] = rowsByNumber[no.toLowerCase()] || []).push(r.row); }
        });
        /** @param {number[]} others */
        function rowList(others) {
            return plural(others.length, "row ", "rows ") +
                (others.length === 1 ? String(others[0]) : others.slice(0, -1).join(", ") + " and " + others[others.length - 1]);
        }
        list.forEach(function (r) {
            var same = rowsByNumber[r.values.studentNo.toLowerCase()];
            if (!r.errors.studentNo && same && same.length > 1) {
                r.errors.studentNo = "This Student Number is also on " + rowList(same.filter(function (n) { return n !== r.row; })) + " of the file.";
            }
        });
    }

    /** @param {ImportRecord} r */
    function hasErrors(r) { return Object.keys(r.errors).length > 0; }

    /**
     * What one valid row will set (Program as its code, Year Level as a number).
     * @param {ImportRecord} r
     */
    function rowTarget(r) {
        var p = findProgram(r.values.program);
        return { program: p ? p.code : (r.student ? r.student.program : r.values.program), yearLevel: yearNumber(r.values.yearLevel) };
    }

    /** @param {ImportRecord} r */
    function unchanged(r) {
        if (!r.student || hasErrors(r)) { return false; }
        var t = rowTarget(r);
        return t.program === r.student.program && t.yearLevel === r.student.yearLevel;
    }

    /**
     * Shows the preview table and the counts. `serverNote` replaces the usual message (after the server refused).
     * @param {{ tone: string, title: string, text: string } | null} serverNote
     */
    function renderReview(serverNote) {
        var bad = records.filter(hasErrors).length;
        var good = records.length - bad;
        var same = records.filter(unchanged).length;
        req(importModal, '[data-stu-count="total"]', HTMLElement).textContent = formatCount(records.length);
        req(importModal, '[data-stu-count="valid"]', HTMLElement).textContent = formatCount(good);
        req(importModal, '[data-stu-count="invalid"]', HTMLElement).textContent = formatCount(bad);

        previewBody.textContent = "";
        records.forEach(function (r) {
            var wrong = hasErrors(r);
            var tr = document.createElement("tr");
            tr.className = wrong ? "gw-stu-row-bad" : "gw-stu-row-ok";
            tr.setAttribute("data-stu-row", String(r.row));
            tr.hidden = onlyErrors.checked && !wrong;
            tr.appendChild(make("td", "gw-stu-cell-row", String(r.row)));
            var noCell = make("td", r.errors.studentNo ? "gw-stu-cell-bad" : "", r.values.studentNo || DASH);
            if (!r.values.studentNo) { noCell.classList.add("gw-stu-cell-empty"); }
            tr.appendChild(noCell);
            var who = make("td", r.student ? "" : "gw-stu-cell-empty", r.student ? (r.student.fullName || r.student.studentNo) : DASH);
            tr.appendChild(who);
            ["program", "yearLevel"].forEach(function (k) {
                var raw = k === "program" ? r.values.program : r.values.yearLevel;
                var td = make("td", r.errors[k] ? "gw-stu-cell-bad" : "", raw || DASH);
                if (!raw) { td.classList.add("gw-stu-cell-empty"); }
                tr.appendChild(td);
            });
            var status = make("td", "gw-stu-cell-status");
            status.appendChild(make("span", "gw-badge gw-stu-status " + (wrong ? "gw-stu-status-bad" : "gw-stu-status-ok"),
                wrong ? "Needs fixing" : unchanged(r) ? "No change" : "Ready"));
            tr.appendChild(status);
            var details = make("td", "gw-stu-cell-errors");
            if (wrong) {
                var ul = make("ul", "gw-stu-errors");
                FIELDS.forEach(function (f) {
                    if (r.errors[f.key]) { ul.appendChild(make("li", "", r.errors[f.key])); }
                });
                details.appendChild(ul);
            } else {
                details.textContent = DASH;
                details.classList.add("gw-stu-cell-empty");
            }
            tr.appendChild(details);
            previewBody.appendChild(tr);
        });

        if (serverNote) {
            setAlert(reviewMessage, serverNote.tone, serverNote.title, serverNote.text);
        } else if (notConnected) {
            // the real blocker is the missing connection, not the rows
            setAlert(reviewMessage, "warn", "These rows cannot be saved yet.",
                "Student records are not connected to the database, so the rows cannot be matched to student accounts and nothing can be saved. Nothing has been saved.");
        } else if (!options || !byNumber) {
            setAlert(reviewMessage, "warn", "These rows cannot be fully checked.",
                "The " + (!byNumber ? "student list" : "program list") + " could not be loaded. Close this window, reload the page and upload the file again. Nothing has been saved.");
        } else if (bad) {
            setAlert(reviewMessage, "warn", formatCount(bad) + " of " + formatCount(records.length) + " " + plural(records.length, "row has", "rows have") + " errors.",
                "Nothing will be updated until every row is correct. Fix the rows marked \"Needs fixing\" in your file, save it, then choose Replace file to check it again.");
        } else {
            setAlert(reviewMessage, "ok", "All " + formatCount(records.length) + " " + plural(records.length, "row is", "rows are") + " ready.",
                (same ? formatCount(same) + " already " + plural(same, "has", "have") + " these values. " : "") +
                "Only Program and Year Level will change. Nothing is saved until you choose Update.");
        }

        var canRun = bad === 0 && !notConnected && !!byNumber && !!options;
        runBtn.hidden = false;
        runBtn.disabled = !canRun || importing;
        runBtn.textContent = "Update " + formatCount(records.length) + " " + plural(records.length, "student", "students");
        showPhase("review");
        setStep(canRun ? 5 : 4);
    }

    onlyErrors.addEventListener("change", function () {
        all(previewBody, "tr[data-stu-row]", HTMLTableRowElement).forEach(function (tr) {
            tr.hidden = onlyErrors.checked && !tr.classList.contains("gw-stu-row-bad");
        });
    });

    // ----- step 5: confirm and update (all or nothing, checked again by the server) -----
    runBtn.addEventListener("click", function () {
        if (importing || !records.length || records.some(hasErrors)) { return; }
        var n = records.length;
        var label = formatCount(n) + " " + plural(n, "student", "students");
        GW.confirm({
            title: "Update " + label + "?",
            message: "The Program and Year Level of " + label + " will be set from the file. No accounts are created, and names, emails and sign-in stay as they are. If the server finds a problem in any row, nothing is updated.",
            okText: "Update " + label,
            cancelText: "Go back"
        }).then(function (ok) {
            if (ok) { runUpdate(); }
        });
    });

    function runUpdate() {
        importing = true;
        runBtn.disabled = true;
        runBtn.textContent = "Updating...";
        cancelBtn.disabled = true;
        var payload = records.map(function (r) {
            var t = rowTarget(r);
            return { row: r.row, studentNo: r.values.studentNo, program: t.program, yearLevel: t.yearLevel };
        });
        callServer(urls.update, { rows: JSON.stringify(payload) }).then(function (data) {
            if (prop(data, "ok") === true) {
                var updated = parseInt(str(prop(data, "updated")), 10);
                var same = parseInt(str(prop(data, "unchanged")), 10);
                var message = str(prop(data, "message"));
                var title = isNaN(updated)
                    ? "Update finished."
                    : formatCount(updated) + " " + plural(updated, "student was", "students were") + " updated.";
                var extra = !isNaN(same) && same > 0 ? formatCount(same) + " already had these values. " : "";
                setAlert(resultBox, "ok", title, extra + (message && message !== title ? message : "The student list shows the new Program and Year Level."));
                showPhase("result");
                setStep(6);
                runBtn.hidden = true;
                cancelBtn.hidden = true;
                doneBtn.hidden = false;
                GW.toast("success", title, { title: "Students updated" });
                loadList();
                return;
            }
            // refused: show the server's reasons next to the rows (nothing was saved)
            var rowsFromServer = prop(data, "rows");
            var marked = 0;
            if (Array.isArray(rowsFromServer)) {
                rowsFromServer.forEach(function (item) {
                    var rowNo = parseInt(str(prop(item, "row")), 10);
                    var errs = readErrors(prop(item, "errors"));
                    records.forEach(function (r) {
                        if (r.row === rowNo && Object.keys(errs).length) {
                            Object.keys(errs).forEach(function (k) { r.errors[k] = errs[k]; });
                            marked++;
                        }
                    });
                });
            }
            var serverMessage = str(prop(data, "message"));
            renderReview({
                tone: "error",
                title: "Nothing was updated.",
                text: (serverMessage && serverMessage !== "Nothing was updated." ? serverMessage.replace(/^Nothing was updated\.\s*/, "") + " " : "") +
                    (marked ? "Fix the rows marked \"Needs fixing\" in your file, then choose Replace file to check it again." : "Please try again.")
            });
        }).catch(function (err) {
            var p = asProblem(err);
            if (p.kind === "notconnected") { showNotConnected(); }
            renderReview({ tone: "error", title: "Nothing was updated.", text: problemText(p) });
        }).then(function () {
            importing = false;
            cancelBtn.disabled = false;
            if (!runBtn.hidden) {
                runBtn.textContent = "Update " + formatCount(records.length) + " " + plural(records.length, "student", "students");
                runBtn.disabled = records.some(hasErrors) || notConnected;
            }
        });
    }

    // ---------- start ----------
    renderOptions();
    loadOptions().then(function () { return loadList(); });
})();
