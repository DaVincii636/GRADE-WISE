/// <reference path="gw-globals.d.ts" />
// Admin > Subjects (Views/Admin/Subjects.cshtml): the subject catalogue (Docs/Registrar-API.md, section 5.1).
// Lists subjects from the server, searches them, and adds / edits one at a time through a dialog
// (Code, Title, Units, Offered). Nothing is kept in the browser: "saved" is shown only after the server says so.

(function () {
    "use strict";

    var pageEl = document.getElementById("gw-subjects");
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
        if (!(el instanceof type)) { throw new Error("Subjects page: " + selector + " is missing."); }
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

    /** @param {number} units  3 -> "3", 1.5 -> "1.5" */
    function unitsText(units) { return String(Math.round(units * 10) / 10); }

    // ---------- server (same conventions as the other Admin pages) ----------
    var urls = {
        list: page.getAttribute("data-list-url") || "",
        save: page.getAttribute("data-save-url") || "",
        offered: page.getAttribute("data-offered-url") || ""
    };
    var token = req(document, '#gw-sub-token input[name="__RequestVerificationToken"]', HTMLInputElement).value;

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
            case "notconnected": return "Subjects are not connected to the database yet.";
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

    var connectionBanner = req(page, "[data-sub-connection]", HTMLElement);
    var notConnected = false;

    function showNotConnected() {
        notConnected = true;
        connectionBanner.textContent = "";
        connectionBanner.appendChild(make("strong", "", "Subjects are not connected yet. "));
        connectionBanner.appendChild(document.createTextNode(
            "Subjects cannot be listed or saved until the server side of this page is ready. Nothing on this page has been saved."));
        connectionBanner.hidden = false;
    }

    // ================================================================
    // The catalogue
    // ================================================================
    /**
     * @typedef {{ id: string, code: string, title: string, units: number, isActive: boolean,
     *             authorizedFacultyCount: number, classCountThisTerm: number, classCount: number, search: string }} Subject
     */
    /** @type {Subject[]} */
    var subjects = [];
    var rowsBody = req(page, "[data-sub-rows]", HTMLElement);
    var listError = req(page, "[data-sub-list-error]", HTMLElement);
    var searchInput = req(page, "#gw-sub-search", HTMLInputElement);
    var countText = req(page, "#gw-sub-count", HTMLElement);
    var states = all(page, "[data-sub-state]", HTMLElement);

    /** @param {string} name */
    function showState(name) {
        states.forEach(function (el) { el.hidden = el.getAttribute("data-sub-state") !== name; });
    }

    /**
     * @param {unknown} raw
     * @returns {Subject | null}
     */
    function readSubject(raw) {
        var id = str(prop(raw, "id"));
        var code = str(prop(raw, "code")).trim();
        if (!id || !code) { return null; }
        var title = str(prop(raw, "title")).trim();
        var thisTerm = num(prop(raw, "classCountThisTerm"));
        return {
            id: id,
            code: code,
            title: title,
            units: num(prop(raw, "units")),
            isActive: prop(raw, "isActive") !== false,
            authorizedFacultyCount: num(prop(raw, "authorizedFacultyCount")),
            classCountThisTerm: thisTerm,
            // all terms; older answers without it fall back to this term's count
            classCount: prop(raw, "classCount") === undefined ? thisTerm : num(prop(raw, "classCount")),
            search: (code + " " + title).toLowerCase()
        };
    }

    function renderList() {
        if (!subjects.length) {
            showState("empty");
            countText.textContent = "";
            return;
        }
        var query = squash(searchInput.value);
        var words = query ? query.split(" ") : [];
        var matches = subjects.filter(function (s) {
            return words.every(function (w) { return s.search.indexOf(w) !== -1; });
        });
        if (!matches.length) {
            showState("nomatch");
            countText.textContent = "No subjects match " + JSON.stringify(searchInput.value.trim()) + ".";
            return;
        }
        rowsBody.textContent = "";
        matches.forEach(function (s) {
            var tr = document.createElement("tr");
            if (!s.isActive) { tr.className = "gw-catalog-row-off"; }
            var code = make("td");
            code.appendChild(make("code", "gw-acct-id", s.code));
            tr.appendChild(code);
            var titleCell = make("td", "gw-catalog-name", s.title);
            // on phones the Units column is hidden and the units show under the title instead
            titleCell.appendChild(make("span", "gw-catalog-phone-line", unitsText(s.units) + " " + plural(s.units, "unit", "units")));
            tr.appendChild(titleCell);
            tr.appendChild(make("td", "gw-catalog-num gw-catalog-units-col", unitsText(s.units)));
            tr.appendChild(make("td", "gw-catalog-num gw-catalog-wide", String(s.authorizedFacultyCount)));
            tr.appendChild(make("td", "gw-catalog-num gw-catalog-wide", String(s.classCountThisTerm)));
            var status = make("td");
            status.appendChild(make("span", "gw-badge " + (s.isActive ? "gw-catalog-on" : "gw-catalog-off"), s.isActive ? "Offered" : "Not offered"));
            tr.appendChild(status);
            var actions = make("td", "gw-catalog-actions");
            var edit = document.createElement("button");
            edit.type = "button";
            edit.className = "gw-btn gw-btn-small gw-btn-outline";
            edit.textContent = "Edit";
            edit.setAttribute("aria-label", "Edit " + s.code);
            edit.setAttribute("data-sub-edit", s.id);
            actions.appendChild(edit);
            // quick switch between Offered and Not offered
            var toggle = document.createElement("button");
            toggle.type = "button";
            toggle.className = "gw-btn gw-btn-small gw-btn-outline";
            toggle.style.marginLeft = "0.5rem";
            toggle.textContent = s.isActive ? "Mark not offered" : "Mark offered";
            toggle.setAttribute("aria-label", (s.isActive ? "Mark " + s.code + " as not offered" : "Mark " + s.code + " as offered"));
            toggle.setAttribute("data-sub-toggle", s.id);
            actions.appendChild(toggle);
            actions.style.whiteSpace = "nowrap";
            tr.appendChild(actions);
            rowsBody.appendChild(tr);
        });
        showState("table");
        var offered = subjects.filter(function (s) { return s.isActive; }).length;
        countText.textContent = query
            ? matches.length + " of " + subjects.length + " " + plural(subjects.length, "subject", "subjects") + " match."
            : subjects.length + " " + plural(subjects.length, "subject", "subjects") + ", " + offered + " offered.";
    }

    function loadList() {
        showState("loading");
        countText.textContent = "";
        searchInput.disabled = true;
        return callServer(urls.list, null).then(function (data) {
            var list = prop(data, "subjects");
            if (!Array.isArray(list)) { throw problem("badresponse"); }
            /** @type {Subject[]} */
            var read = [];
            list.forEach(function (raw) {
                var s = readSubject(raw);
                if (s) { read.push(s); }
            });
            // offered first, then by code
            read.sort(function (a, b) {
                return (a.isActive === b.isActive ? 0 : a.isActive ? -1 : 1) || a.code.localeCompare(b.code);
            });
            subjects = read;
            searchInput.disabled = !subjects.length;   // nothing to search in an empty catalogue
            renderList();
        }, function (err) {
            var p = asProblem(err);
            if (p.kind === "notconnected") { showNotConnected(); }
            listError.textContent = " " + problemText(p);
            showState("error");
        });
    }

    searchInput.addEventListener("input", renderList);
    req(page, "[data-sub-clear]", HTMLButtonElement).addEventListener("click", function () {
        searchInput.value = "";
        renderList();
        searchInput.focus();
    });
    req(page, "[data-sub-retry]", HTMLButtonElement).addEventListener("click", function () { loadList(); });

    // ================================================================
    // Add / edit dialog
    // ================================================================
    var modal = req(document, "#gw-sub-modal", HTMLElement);
    var form = req(modal, "#gw-sub-form", HTMLFormElement);
    var titleEl = req(modal, "[data-sub-modal-title]", HTMLElement);
    var formError = req(modal, "[data-sub-form-error]", HTMLElement);
    var saveBtn = req(modal, "[data-sub-save]", HTMLButtonElement);
    var codeInput = req(modal, "#sub-code", HTMLInputElement);
    var titleInput = req(modal, "#sub-title", HTMLInputElement);
    var unitsInput = req(modal, "#sub-units", HTMLInputElement);
    var activeInput = req(modal, "#sub-isActive", HTMLInputElement);
    var codeHint = req(modal, "#sub-code-hint", HTMLElement);
    /** @type {Record<string, HTMLElement>} */
    var errorEls = {
        code: req(modal, "#sub-code-error", HTMLElement),
        title: req(modal, "#sub-title-error", HTMLElement),
        units: req(modal, "#sub-units-error", HTMLElement)
    };
    /** @type {Record<string, HTMLInputElement>} */
    var inputs = { code: codeInput, title: titleInput, units: unitsInput };
    var FIELD_ORDER = ["code", "title", "units"];
    var CODE_HINT = codeHint.textContent || "";
    var CODE = /^[A-Za-z0-9-]{2,12}$/;
    var TITLE_MAX = 150;

    /** @type {Subject | null} the subject being edited (null = adding) */
    var editing = null;
    var tried = false;
    var busy = false;

    /** @returns {{ code: string, title: string, unitsText: string, units: number, isActive: boolean }} */
    function values() {
        var raw = unitsInput.value.trim();
        return {
            code: codeInput.value.trim().toUpperCase(),
            title: titleInput.value.trim().replace(/\s+/g, " "),
            unitsText: raw,
            // a number field gives "" when what was typed is not a number
            units: raw === "" ? NaN : Number(raw),
            isActive: activeInput.checked
        };
    }

    /** @returns {Record<string, string>} */
    function check() {
        var v = values();
        /** @type {Record<string, string>} */
        var errors = {};
        if (!v.code) { errors.code = "Subject code is required."; }
        else if (!CODE.test(v.code)) { errors.code = "Subject code must be 2 to 12 letters, numbers or dashes."; }
        else if (subjects.some(function (s) { return s.code.toUpperCase() === v.code && (!editing || s.id !== editing.id); })) {
            errors.code = "A subject with the code " + v.code + " already exists.";
        }
        if (!v.title) { errors.title = "Subject title is required."; }
        else if (v.title.length > TITLE_MAX) { errors.title = "Subject title must be " + TITLE_MAX + " characters or fewer."; }
        var badUnits = unitsInput.validity && unitsInput.validity.badInput;
        if (!v.unitsText && !badUnits) { errors.units = "Units are required."; }
        else if (badUnits || isNaN(v.units) || v.units < 0.5 || v.units > 10 || Math.round(v.units * 2) !== v.units * 2) {
            errors.units = "Units must be between 0.5 and 10, in steps of 0.5.";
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

    /** @param {Subject | null} subject */
    function openDialog(subject) {
        editing = subject;
        tried = false;
        form.reset();
        showErrors({});
        showFormError("");
        saveBtn.disabled = false;
        saveBtn.textContent = "Save subject";
        titleEl.textContent = subject ? "Edit subject " + subject.code : "Add subject";
        codeInput.readOnly = false;
        codeHint.textContent = CODE_HINT;
        if (subject) {
            codeInput.value = subject.code;
            titleInput.value = subject.title;
            unitsInput.value = unitsText(subject.units);
            activeInput.checked = subject.isActive;
            if (subject.classCount > 0) {
                // classes refer to the code, so it cannot change once used
                codeInput.readOnly = true;
                codeHint.textContent = "The code cannot change: " + subject.classCount + " " + plural(subject.classCount, "class uses", "classes use") + " it.";
            }
        }
        GW.modal.open(modal, { focus: subject && codeInput.readOnly ? titleInput : codeInput });
    }

    req(page, "[data-sub-open-add]", HTMLButtonElement).addEventListener("click", function () { openDialog(null); });

    rowsBody.addEventListener("click", function (e) {
        var target = e.target instanceof Element ? e.target.closest("[data-sub-edit]") : null;
        if (!target) { return; }
        var id = target.getAttribute("data-sub-edit");
        var subject = subjects.filter(function (s) { return s.id === id; })[0];
        if (subject) { openDialog(subject); }
    });

    rowsBody.addEventListener("click", function (e) {
        var target = e.target instanceof Element ? e.target.closest("[data-sub-toggle]") : null;
        if (!(target instanceof HTMLButtonElement) || target.disabled) { return; }
        var id = target.getAttribute("data-sub-toggle");
        var subject = subjects.filter(function (s) { return s.id === id; })[0];
        if (!subject) { return; }
        var turnOn = !subject.isActive;
        target.disabled = true;
        callServer(urls.offered, { id: subject.id, isActive: turnOn ? "true" : "false" }).then(function (data) {
            if (prop(data, "ok") === true) {
                GW.toast("success", str(prop(data, "message")) || (subject.code + (turnOn ? " is now offered." : " is no longer offered.")),
                    { title: turnOn ? "Subject offered" : "Subject not offered" });
                loadList();
                return;
            }
            target.disabled = false;
            GW.toast("error", str(prop(data, "message")) || "The change was not saved.", { title: "Not saved" });
        }, function (err) {
            var p = asProblem(err);
            if (p.kind === "notconnected") { showNotConnected(); }
            target.disabled = false;
            GW.toast("error", problemText(p), { title: "Not saved" });
        });
    });

    [codeInput, titleInput, unitsInput].forEach(function (input) {
        input.addEventListener("input", function () { if (tried) { showErrors(check()); } });
    });

    form.addEventListener("submit", function (e) {
        e.preventDefault();
        if (busy) { return; }
        tried = true;
        showFormError("");
        var errors = check();
        showErrors(errors);
        var firstBad = FIELD_ORDER.filter(function (k) { return !!errors[k]; })[0];
        if (firstBad) {
            if (notConnected) { showFormError("This subject cannot be saved yet: subjects are not connected to the database."); }
            inputs[firstBad].focus();
            return;
        }
        var v = values();
        busy = true;
        saveBtn.disabled = true;
        saveBtn.textContent = "Saving...";
        /** @type {Record<string, string>} */
        var fields = { code: v.code, title: v.title, units: String(v.units), isActive: v.isActive ? "true" : "false" };
        if (editing) { fields.id = editing.id; }
        var wasEditing = !!editing;
        callServer(urls.save, fields).then(function (data) {
            if (prop(data, "ok") === true) {
                GW.modal.close(modal);
                GW.toast("success", str(prop(data, "message")) || (v.code + (wasEditing ? " was saved." : " was added.")), { title: wasEditing ? "Subject saved" : "Subject added" });
                loadList();
                return;
            }
            var serverErrors = readErrors(prop(data, "errors"));
            showErrors(serverErrors);
            showFormError("The subject was not saved. " + (str(prop(data, "message")) || "Please fix the highlighted fields."));
            var bad = FIELD_ORDER.filter(function (k) { return !!serverErrors[k]; })[0];
            if (bad) { inputs[bad].focus(); }
        }, function (err) {
            var p = asProblem(err);
            if (p.kind === "notconnected") { showNotConnected(); }
            showFormError("The subject was not saved. " + problemText(p));
        }).then(function () {
            busy = false;
            saveBtn.disabled = false;
            saveBtn.textContent = "Save subject";
        });
    });

    // ---------- start ----------
    loadList();
})();
