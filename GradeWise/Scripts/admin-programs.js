/// <reference path="gw-globals.d.ts" />
// Admin > Programs (Views/Admin/Programs.cshtml): the managed program list (Docs/Registrar-API.md, section 3).
// Lists the programs from the server, and adds / edits one at a time through a dialog. Nothing is kept in the
// browser and nothing is built in: "saved" is shown only after the server says so.

(function () {
    "use strict";

    var pageEl = document.getElementById("gw-programs");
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
        if (!(el instanceof type)) { throw new Error("Programs page: " + selector + " is missing."); }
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
        var n = parseInt(str(value), 10);
        return isNaN(n) ? 0 : n;
    }

    /**
     * @param {number} n
     * @param {string} one
     * @param {string} many
     */
    function plural(n, one, many) { return n === 1 ? one : many; }

    // ---------- server (same conventions as the Students page) ----------
    var urls = {
        list: page.getAttribute("data-list-url") || "",
        save: page.getAttribute("data-save-url") || ""
    };
    var token = req(document, '#gw-prg-token input[name="__RequestVerificationToken"]', HTMLInputElement).value;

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
            case "notconnected": return "Programs are not connected to the database yet.";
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

    var connectionBanner = req(page, "[data-prg-connection]", HTMLElement);
    var notConnected = false;

    function showNotConnected() {
        notConnected = true;
        connectionBanner.textContent = "";
        connectionBanner.appendChild(make("strong", "", "Programs are not connected yet. "));
        connectionBanner.appendChild(document.createTextNode(
            "Programs cannot be listed or saved until the server side of this page is ready. Nothing on this page has been saved."));
        connectionBanner.hidden = false;
    }

    // ================================================================
    // The list
    // ================================================================
    /**
     * @typedef {{ id: string, code: string, name: string, yearLevels: number, isActive: boolean,
     *             studentCount: number, sectionCount: number, maxYearLevelInUse: number }} Program
     */
    /** @type {Program[]} */
    var programs = [];
    var rowsBody = req(page, "[data-prg-rows]", HTMLElement);
    var listError = req(page, "[data-prg-list-error]", HTMLElement);
    var states = all(page, "[data-prg-state]", HTMLElement);

    /** @param {string} name */
    function showState(name) {
        states.forEach(function (el) { el.hidden = el.getAttribute("data-prg-state") !== name; });
    }

    /**
     * @param {unknown} raw
     * @returns {Program | null}
     */
    function readProgram(raw) {
        var id = str(prop(raw, "id"));
        var code = str(prop(raw, "code")).trim();
        if (!id || !code) { return null; }
        return {
            id: id,
            code: code,
            name: str(prop(raw, "name")).trim(),
            yearLevels: num(prop(raw, "yearLevels")),
            isActive: prop(raw, "isActive") !== false,
            studentCount: num(prop(raw, "studentCount")),
            sectionCount: num(prop(raw, "sectionCount")),
            maxYearLevelInUse: num(prop(raw, "maxYearLevelInUse"))
        };
    }

    function renderList() {
        if (!programs.length) { showState("empty"); return; }
        rowsBody.textContent = "";
        programs.forEach(function (p) {
            var tr = document.createElement("tr");
            if (!p.isActive) { tr.className = "gw-prg-row-off"; }
            var code = make("td");
            code.appendChild(make("code", "gw-acct-id", p.code));
            tr.appendChild(code);
            tr.appendChild(make("td", "gw-prg-cell-name", p.name));
            tr.appendChild(make("td", "gw-prg-cell-num gw-prg-cell-years", String(p.yearLevels)));
            tr.appendChild(make("td", "gw-prg-cell-num gw-prg-cell-count", String(p.studentCount)));
            tr.appendChild(make("td", "gw-prg-cell-num gw-prg-cell-count", String(p.sectionCount)));
            var status = make("td");
            status.appendChild(make("span", "gw-badge gw-prg-status " + (p.isActive ? "gw-prg-status-on" : "gw-prg-status-off"), p.isActive ? "Offered" : "Not offered"));
            tr.appendChild(status);
            var actions = make("td", "gw-prg-cell-actions");
            var edit = document.createElement("button");
            edit.type = "button";
            edit.className = "gw-btn gw-btn-small gw-btn-outline";
            edit.textContent = "Edit";
            edit.setAttribute("aria-label", "Edit " + p.code);
            edit.setAttribute("data-prg-edit", p.id);
            actions.appendChild(edit);
            tr.appendChild(actions);
            rowsBody.appendChild(tr);
        });
        showState("table");
    }

    function loadList() {
        showState("loading");
        return callServer(urls.list, null).then(function (data) {
            var list = prop(data, "programs");
            if (!Array.isArray(list)) { throw problem("badresponse"); }
            /** @type {Program[]} */
            var read = [];
            list.forEach(function (raw) {
                var p = readProgram(raw);
                if (p) { read.push(p); }
            });
            // offered first, then by code
            read.sort(function (a, b) {
                return (a.isActive === b.isActive ? 0 : a.isActive ? -1 : 1) || a.code.localeCompare(b.code);
            });
            programs = read;
            renderList();
        }, function (err) {
            var p = asProblem(err);
            if (p.kind === "notconnected") { showNotConnected(); }
            listError.textContent = " " + problemText(p);
            showState("error");
        });
    }

    req(page, "[data-prg-retry]", HTMLButtonElement).addEventListener("click", function () { loadList(); });

    // ================================================================
    // Add / edit dialog
    // ================================================================
    var modal = req(document, "#gw-prg-modal", HTMLElement);
    var form = req(modal, "#gw-prg-form", HTMLFormElement);
    var titleEl = req(modal, "[data-prg-modal-title]", HTMLElement);
    var formError = req(modal, "[data-prg-form-error]", HTMLElement);
    var saveBtn = req(modal, "[data-prg-save]", HTMLButtonElement);
    var codeInput = req(modal, "#prg-code", HTMLInputElement);
    var nameInput = req(modal, "#prg-name", HTMLInputElement);
    var yearSelect = req(modal, "#prg-yearLevels", HTMLSelectElement);
    var activeInput = req(modal, "#prg-isActive", HTMLInputElement);
    var codeHint = req(modal, "#prg-code-hint", HTMLElement);
    var yearHint = req(modal, "#prg-yearLevels-hint", HTMLElement);
    /** @type {Record<string, HTMLElement>} */
    var errorEls = {
        code: req(modal, "#prg-code-error", HTMLElement),
        name: req(modal, "#prg-name-error", HTMLElement),
        yearLevels: req(modal, "#prg-yearLevels-error", HTMLElement)
    };
    /** @type {Record<string, HTMLInputElement | HTMLSelectElement>} */
    var inputs = { code: codeInput, name: nameInput, yearLevels: yearSelect };
    var CODE_HINT = codeHint.textContent || "";
    var YEAR_HINT = yearHint.textContent || "";
    var CODE = /^[A-Za-z0-9-]{2,12}$/;
    var NAME_MAX = 120;

    /** @type {Program | null} the program being edited (null = adding) */
    var editing = null;
    var tried = false;
    var busy = false;

    /** @returns {{ code: string, name: string, yearLevels: string, isActive: boolean }} */
    function values() {
        return {
            code: codeInput.value.trim().toUpperCase(),
            name: nameInput.value.trim().replace(/\s+/g, " "),
            yearLevels: yearSelect.value,
            isActive: activeInput.checked
        };
    }

    /** @returns {Record<string, string>} */
    function check() {
        var v = values();
        /** @type {Record<string, string>} */
        var errors = {};
        if (!v.code) { errors.code = "Program code is required."; }
        else if (!CODE.test(v.code)) { errors.code = "Program code must be 2 to 12 letters, numbers or dashes."; }
        else if (programs.some(function (p) { return p.code.toUpperCase() === v.code && (!editing || p.id !== editing.id); })) {
            errors.code = "A program with the code " + v.code + " already exists.";
        }
        if (!v.name) { errors.name = "Program name is required."; }
        else if (v.name.length > NAME_MAX) { errors.name = "Program name must be " + NAME_MAX + " characters or fewer."; }
        var years = parseInt(v.yearLevels, 10);
        if (!v.yearLevels) { errors.yearLevels = "Number of year levels is required."; }
        else if (isNaN(years) || years < 1 || years > 6) { errors.yearLevels = "Choose 1 to 6 year levels."; }
        else if (editing && years < editing.maxYearLevelInUse) {
            errors.yearLevels = "At least " + editing.maxYearLevelInUse + " year levels are needed: students or sections of " + editing.code + " are in year " + editing.maxYearLevelInUse + ".";
        }
        return errors;
    }

    /** @param {Record<string, string>} errors */
    function showErrors(errors) {
        Object.keys(errorEls).forEach(function (k) {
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

    /** @param {Program | null} program */
    function openDialog(program) {
        editing = program;
        tried = false;
        form.reset();
        showErrors({});
        showFormError("");
        saveBtn.disabled = false;
        saveBtn.textContent = "Save Program";
        titleEl.textContent = program ? "Edit program " + program.code : "Add program";
        codeInput.readOnly = false;
        codeHint.textContent = CODE_HINT;
        yearHint.textContent = YEAR_HINT;
        if (program) {
            codeInput.value = program.code;
            nameInput.value = program.name;
            yearSelect.value = String(program.yearLevels);
            activeInput.checked = program.isActive;
            var inUse = program.studentCount + program.sectionCount;
            if (inUse > 0) {
                // students and sections refer to the code, so it cannot change once used
                codeInput.readOnly = true;
                codeHint.textContent = "The code cannot change: " + program.studentCount + " " + plural(program.studentCount, "student", "students") +
                    " and " + program.sectionCount + " " + plural(program.sectionCount, "section", "sections") + " use it.";
            }
            if (program.maxYearLevelInUse > 0) {
                yearHint.textContent = YEAR_HINT + " Students or sections are in year " + program.maxYearLevelInUse + ", so it cannot be lower than that.";
            }
        }
        GW.modal.open(modal, { focus: program && codeInput.readOnly ? nameInput : codeInput });
    }

    req(page, "[data-prg-open-add]", HTMLButtonElement).addEventListener("click", function () { openDialog(null); });

    rowsBody.addEventListener("click", function (e) {
        var target = e.target instanceof Element ? e.target.closest("[data-prg-edit]") : null;
        if (!target) { return; }
        var id = target.getAttribute("data-prg-edit");
        var program = programs.filter(function (p) { return p.id === id; })[0];
        if (program) { openDialog(program); }
    });

    [codeInput, nameInput].forEach(function (input) {
        input.addEventListener("input", function () { if (tried) { showErrors(check()); } });
    });
    yearSelect.addEventListener("change", function () { if (tried) { showErrors(check()); } });

    form.addEventListener("submit", function (e) {
        e.preventDefault();
        if (busy) { return; }
        tried = true;
        showFormError("");
        var errors = check();
        showErrors(errors);
        var firstBad = ["code", "name", "yearLevels"].filter(function (k) { return !!errors[k]; })[0];
        if (firstBad) {
            if (notConnected) { showFormError("This program cannot be saved yet: programs are not connected to the database."); }
            inputs[firstBad].focus();
            return;
        }
        var v = values();
        busy = true;
        saveBtn.disabled = true;
        saveBtn.textContent = "Saving...";
        /** @type {Record<string, string>} */
        var fields = { code: v.code, name: v.name, yearLevels: v.yearLevels, isActive: v.isActive ? "true" : "false" };
        if (editing) { fields.id = editing.id; }
        var wasEditing = !!editing;
        callServer(urls.save, fields).then(function (data) {
            if (prop(data, "ok") === true) {
                GW.modal.close(modal);
                GW.toast("success", str(prop(data, "message")) || (v.code + (wasEditing ? " was saved." : " was added.")), { title: wasEditing ? "Program saved" : "Program added" });
                loadList();
                return;
            }
            var serverErrors = readErrors(prop(data, "errors"));
            showErrors(serverErrors);
            showFormError("The program was not saved. " + (str(prop(data, "message")) || "Please fix the highlighted fields."));
            var bad = ["code", "name", "yearLevels"].filter(function (k) { return !!serverErrors[k]; })[0];
            if (bad) { inputs[bad].focus(); }
        }, function (err) {
            var p = asProblem(err);
            if (p.kind === "notconnected") { showNotConnected(); }
            showFormError("The program was not saved. " + problemText(p));
        }).then(function () {
            busy = false;
            saveBtn.disabled = false;
            saveBtn.textContent = "Save Program";
        });
    });

    // ---------- start ----------
    loadList();
})();
