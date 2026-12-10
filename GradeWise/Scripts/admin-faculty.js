/// <reference path="gw-globals.d.ts" />
// Admin > Faculty (Views/Admin/Faculty.cshtml): which subjects each faculty member may teach
// (Docs/Registrar-API.md, section 5.2). Lists faculty with their authorized subjects, and edits one member's list
// through a dialog (a searchable checklist of the subject catalogue). Accounts stay on the Accounts page.
// Nothing is kept in the browser: "saved" is shown only after the server says so.

(function () {
    "use strict";

    var pageEl = document.getElementById("gw-faculty");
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
        if (!(el instanceof type)) { throw new Error("Faculty page: " + selector + " is missing."); }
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

    var DASH = String.fromCharCode(0x2014);

    // ---------- server (same conventions as the other Admin pages) ----------
    var urls = {
        list: page.getAttribute("data-list-url") || "",
        subjects: page.getAttribute("data-subjects-url") || "",
        save: page.getAttribute("data-save-url") || ""
    };
    var token = req(document, '#gw-fac-token input[name="__RequestVerificationToken"]', HTMLInputElement).value;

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
            case "notconnected": return "Faculty subjects are not connected to the database yet.";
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

    var connectionBanner = req(page, "[data-fac-connection]", HTMLElement);
    var notConnected = false;

    function showNotConnected() {
        notConnected = true;
        connectionBanner.textContent = "";
        connectionBanner.appendChild(make("strong", "", "Faculty subjects are not connected yet. "));
        connectionBanner.appendChild(document.createTextNode(
            "Faculty and their subjects cannot be listed or saved until the server side of this page is ready. Nothing on this page has been saved."));
        connectionBanner.hidden = false;
    }

    // ================================================================
    // Data
    // ================================================================
    /** @typedef {{ id: string, code: string, title: string, units: number, isActive: boolean }} CatalogueSubject */
    /**
     * @typedef {{ id: string, name: string, email: string, isActive: boolean, subjects: { id: string, code: string, title: string }[],
     *             classCountThisTerm: number, search: string }} FacultyMember
     */
    /** @type {FacultyMember[]} */
    var faculty = [];
    /** @type {CatalogueSubject[] | null} the subject catalogue (null until loaded or when it failed) */
    var catalogue = null;
    var catalogueProblem = "";

    /**
     * @param {unknown} raw
     * @returns {FacultyMember | null}
     */
    function readFaculty(raw) {
        var id = str(prop(raw, "id"));
        if (!id) { return null; }
        var name = str(prop(raw, "name")).trim();
        var email = str(prop(raw, "email")).trim();
        /** @type {{ id: string, code: string, title: string }[]} */
        var subs = [];
        var rawSubs = prop(raw, "subjects");
        if (Array.isArray(rawSubs)) {
            rawSubs.forEach(function (s) {
                var sid = str(prop(s, "id"));
                if (sid) { subs.push({ id: sid, code: str(prop(s, "code")).trim(), title: str(prop(s, "title")).trim() }); }
            });
        }
        subs.sort(function (a, b) { return a.code.localeCompare(b.code); });
        return {
            id: id,
            name: name || email || id,
            email: email,
            isActive: prop(raw, "isActive") !== false,
            subjects: subs,
            classCountThisTerm: num(prop(raw, "classCountThisTerm")),
            search: (name + " " + email + " " + subs.map(function (s) { return s.code; }).join(" ")).toLowerCase()
        };
    }

    /**
     * @param {unknown} raw
     * @returns {CatalogueSubject | null}
     */
    function readCatalogueSubject(raw) {
        var id = str(prop(raw, "id"));
        var code = str(prop(raw, "code")).trim();
        if (!id || !code) { return null; }
        return { id: id, code: code, title: str(prop(raw, "title")).trim(), units: num(prop(raw, "units")), isActive: prop(raw, "isActive") !== false };
    }

    // ================================================================
    // The list
    // ================================================================
    var rowsBody = req(page, "[data-fac-rows]", HTMLElement);
    var listError = req(page, "[data-fac-list-error]", HTMLElement);
    var searchInput = req(page, "#gw-fac-search", HTMLInputElement);
    var countText = req(page, "#gw-fac-count", HTMLElement);
    var states = all(page, "[data-fac-state]", HTMLElement);
    var CHIPS_SHOWN = 8;

    /** @param {string} name */
    function showState(name) {
        states.forEach(function (el) { el.hidden = el.getAttribute("data-fac-state") !== name; });
    }

    function renderList() {
        if (!faculty.length) {
            showState("empty");
            countText.textContent = "";
            return;
        }
        var query = squash(searchInput.value);
        var words = query ? query.split(" ") : [];
        var matches = faculty.filter(function (f) {
            return words.every(function (w) { return f.search.indexOf(w) !== -1; });
        });
        if (!matches.length) {
            showState("nomatch");
            countText.textContent = "No faculty match " + JSON.stringify(searchInput.value.trim()) + ".";
            return;
        }
        rowsBody.textContent = "";
        matches.forEach(function (f) {
            var tr = document.createElement("tr");
            if (!f.isActive) { tr.className = "gw-catalog-row-off"; }

            var who = make("td", "gw-fac-who");
            who.appendChild(make("span", "gw-fac-name", f.name));
            if (f.email) { who.appendChild(make("span", "gw-fac-email", f.email)); }
            tr.appendChild(who);

            var subjectsCell = make("td", "gw-fac-subjects");
            if (f.subjects.length) {
                var chips = make("ul", "gw-fac-chips");
                chips.setAttribute("aria-label", f.subjects.length + " " + plural(f.subjects.length, "subject", "subjects"));
                f.subjects.slice(0, CHIPS_SHOWN).forEach(function (s) {
                    var chip = make("li", "gw-fac-chip", s.code);
                    if (s.title) { chip.title = s.title; }
                    chips.appendChild(chip);
                });
                if (f.subjects.length > CHIPS_SHOWN) {
                    chips.appendChild(make("li", "gw-fac-chip gw-fac-chip-more", "+" + (f.subjects.length - CHIPS_SHOWN) + " more"));
                }
                subjectsCell.appendChild(chips);
            } else {
                subjectsCell.appendChild(make("span", "gw-muted", "None yet"));
            }
            tr.appendChild(subjectsCell);

            tr.appendChild(make("td", "gw-catalog-num gw-catalog-wide", String(f.classCountThisTerm)));
            var account = make("td", "gw-catalog-wide");
            account.appendChild(make("span", "gw-badge " + (f.isActive ? "gw-catalog-on" : "gw-catalog-off"), f.isActive ? "Active" : "Disabled"));
            tr.appendChild(account);

            var actions = make("td", "gw-catalog-actions");
            var edit = document.createElement("button");
            edit.type = "button";
            edit.className = "gw-btn gw-btn-small gw-btn-outline";
            edit.textContent = "Edit subjects";
            edit.setAttribute("data-fac-edit", f.id);
            if (f.isActive) {
                edit.setAttribute("aria-label", "Edit subjects of " + f.name);
            } else {
                // a disabled account cannot teach; enable it on Accounts first
                edit.disabled = true;
                edit.title = "This account is disabled. Enable it on the Accounts page first.";
                edit.setAttribute("aria-label", "Edit subjects of " + f.name + " (account disabled)");
            }
            actions.appendChild(edit);
            tr.appendChild(actions);
            rowsBody.appendChild(tr);
        });
        showState("table");
        var withNone = faculty.filter(function (f) { return f.isActive && !f.subjects.length; }).length;
        countText.textContent = query
            ? matches.length + " of " + faculty.length + " faculty match."
            : faculty.length + " faculty" + (withNone ? ", " + withNone + " without subjects yet." : ".");
    }

    function loadList() {
        showState("loading");
        countText.textContent = "";
        searchInput.disabled = true;
        return callServer(urls.list, null).then(function (data) {
            var list = prop(data, "faculty");
            if (!Array.isArray(list)) { throw problem("badresponse"); }
            /** @type {FacultyMember[]} */
            var read = [];
            list.forEach(function (raw) {
                var f = readFaculty(raw);
                if (f) { read.push(f); }
            });
            // active accounts first, then by name
            read.sort(function (a, b) {
                return (a.isActive === b.isActive ? 0 : a.isActive ? -1 : 1) || a.name.localeCompare(b.name, undefined, { sensitivity: "base" });
            });
            faculty = read;
            searchInput.disabled = !faculty.length;   // nothing to search in an empty list
            renderList();
        }, function (err) {
            var p = asProblem(err);
            if (p.kind === "notconnected") { showNotConnected(); }
            listError.textContent = " " + problemText(p);
            showState("error");
        });
    }

    function loadCatalogue() {
        return callServer(urls.subjects, null).then(function (data) {
            var list = prop(data, "subjects");
            if (!Array.isArray(list)) { throw problem("badresponse"); }
            /** @type {CatalogueSubject[]} */
            var read = [];
            list.forEach(function (raw) {
                var s = readCatalogueSubject(raw);
                if (s) { read.push(s); }
            });
            read.sort(function (a, b) { return a.code.localeCompare(b.code); });
            catalogue = read;
        }, function (err) {
            var p = asProblem(err);
            if (p.kind === "notconnected") { showNotConnected(); }
            catalogue = null;
            catalogueProblem = p.kind === "notconnected" ? "Subjects are not connected to the database yet." : problemText(p);
        });
    }

    searchInput.addEventListener("input", renderList);
    req(page, "[data-fac-clear]", HTMLButtonElement).addEventListener("click", function () {
        searchInput.value = "";
        renderList();
        searchInput.focus();
    });
    req(page, "[data-fac-retry]", HTMLButtonElement).addEventListener("click", function () {
        loadList();
        if (!catalogue) { loadCatalogue(); }
    });

    // ================================================================
    // Edit subjects dialog
    // ================================================================
    var modal = req(document, "#gw-fac-modal", HTMLElement);
    var titleEl = req(modal, "[data-fac-modal-title]", HTMLElement);
    var formError = req(modal, "[data-fac-form-error]", HTMLElement);
    var pick = req(modal, "[data-fac-pick]", HTMLElement);
    var optionsBox = req(modal, "[data-fac-options]", HTMLElement);
    var optionsEmpty = req(modal, "[data-fac-options-empty]", HTMLElement);
    var noSubjects = req(modal, "[data-fac-no-subjects]", HTMLElement);
    var selectedText = req(modal, "[data-fac-selected]", HTMLElement);
    var subjectSearch = req(modal, "#gw-fac-subject-search", HTMLInputElement);
    var saveBtn = req(modal, "[data-fac-save]", HTMLButtonElement);

    /** @type {FacultyMember | null} */
    var editing = null;
    /** @type {Record<string, boolean>} subject id -> ticked */
    var ticked = {};
    var busy = false;

    /** @param {string} text */
    function showFormError(text) {
        formError.textContent = text;
        formError.hidden = !text;
    }

    function tickedIds() {
        return Object.keys(ticked).filter(function (id) { return ticked[id]; }).sort();
    }

    function renderSelectedCount() {
        var n = tickedIds().length;
        selectedText.textContent = n + " " + plural(n, "subject", "subjects") + " selected";
    }

    /** Builds the checklist: every offered subject, plus subjects no longer offered that are still ticked (so they can be removed). */
    function renderOptions() {
        optionsBox.textContent = "";
        var member = editing;
        if (!catalogue || !member) { return; }
        var list = catalogue.filter(function (s) { return s.isActive || ticked[s.id]; });
        // authorized subjects the catalogue no longer lists (should not happen, but never hide them silently)
        member.subjects.forEach(function (s) {
            if (catalogue && !catalogue.some(function (c) { return c.id === s.id; })) {
                list.push({ id: s.id, code: s.code, title: s.title, units: 0, isActive: false });
            }
        });
        list.forEach(function (s) {
            var label = make("label", "gw-fac-option");
            label.setAttribute("data-fac-option", (s.code + " " + s.title).toLowerCase());
            var box = document.createElement("input");
            box.type = "checkbox";
            box.value = s.id;
            box.checked = !!ticked[s.id];
            if (!s.isActive && !ticked[s.id]) { box.disabled = true; }
            box.addEventListener("change", function () {
                ticked[s.id] = box.checked;
                renderSelectedCount();
            });
            label.appendChild(box);
            var text = make("span", "gw-fac-option-text");
            text.appendChild(make("strong", "", s.code));
            text.appendChild(document.createTextNode(" " + DASH + " " + (s.title || "")));
            if (s.units) { text.appendChild(make("span", "gw-muted gw-fac-option-units", " (" + s.units + " " + plural(s.units, "unit", "units") + ")")); }
            if (!s.isActive) { text.appendChild(make("span", "gw-badge gw-catalog-off gw-fac-option-off", "Not offered")); }
            label.appendChild(text);
            optionsBox.appendChild(label);
        });
        filterOptions();
    }

    function filterOptions() {
        var words = squash(subjectSearch.value).split(" ").filter(Boolean);
        var shown = 0;
        all(optionsBox, "[data-fac-option]", HTMLElement).forEach(function (el) {
            var key = el.getAttribute("data-fac-option") || "";
            var match = words.every(function (w) { return key.indexOf(w) !== -1; });
            el.hidden = !match;
            if (match) { shown++; }
        });
        optionsEmpty.hidden = shown > 0 || !optionsBox.children.length;
    }

    subjectSearch.addEventListener("input", filterOptions);

    /** @param {FacultyMember} member */
    function openDialog(member) {
        editing = member;
        ticked = {};
        member.subjects.forEach(function (s) { ticked[s.id] = true; });
        subjectSearch.value = "";
        showFormError("");
        busy = false;
        saveBtn.textContent = "Save subjects";
        titleEl.textContent = "Subjects for " + member.name;

        var ready = !!catalogue && catalogue.length > 0;
        pick.hidden = !ready;
        noSubjects.hidden = !(catalogue && catalogue.length === 0);
        saveBtn.disabled = !ready;
        if (!catalogue) {
            showFormError("The subject list could not be loaded, so subjects cannot be changed now. " + catalogueProblem);
        }
        renderOptions();
        renderSelectedCount();
        GW.modal.open(modal, { focus: ready ? subjectSearch : null });
    }

    rowsBody.addEventListener("click", function (e) {
        var target = e.target instanceof Element ? e.target.closest("[data-fac-edit]") : null;
        if (!(target instanceof HTMLButtonElement) || target.disabled) { return; }
        var id = target.getAttribute("data-fac-edit");
        var member = faculty.filter(function (f) { return f.id === id; })[0];
        if (!member) { return; }
        // the catalogue may still be on its way (or failed earlier): try once more before opening
        if (!catalogue) {
            loadCatalogue().then(function () { openDialog(member); });
        } else {
            openDialog(member);
        }
    });

    saveBtn.addEventListener("click", function () {
        if (busy || !editing) { return; }
        saveFor(editing);
    });

    /** @param {FacultyMember} member */
    function saveFor(member) {
        var ids = tickedIds();
        var before = member.subjects.map(function (s) { return s.id; }).sort();
        if (ids.join("|") === before.join("|")) {
            // nothing changed: nothing to send
            GW.modal.close(modal);
            return;
        }
        busy = true;
        showFormError("");
        saveBtn.disabled = true;
        saveBtn.textContent = "Saving...";
        callServer(urls.save, { facultyId: member.id, subjectIds: JSON.stringify(ids) }).then(function (data) {
            if (prop(data, "ok") === true) {
                GW.modal.close(modal);
                var still = prop(data, "stillTeaching");
                /** @type {string[]} */
                var kept = [];
                if (Array.isArray(still)) {
                    still.forEach(function (c) {
                        kept.push(str(prop(c, "subjectCode")) + " in " + str(prop(c, "sectionName")) + (str(prop(c, "termName")) ? " (" + str(prop(c, "termName")) + ")" : ""));
                    });
                }
                var message = str(prop(data, "message")) || "Subjects for " + member.name + " were saved.";
                if (kept.length) {
                    // decision B: removing a subject keeps the classes they already have
                    GW.alert({
                        title: "Subjects saved",
                        paragraphs: [
                            [{ text: message }],
                            [{ text: member.name + " still teaches these classes of removed subjects. They stay as they are, with their students and grades; only new classes are stopped:" }],
                            kept.map(function (k, i) { return { text: (i ? "; " : "") + k, bold: true }; })
                        ],
                        okText: "OK"
                    });
                } else {
                    GW.toast("success", message, { title: "Subjects saved" });
                }
                loadList();
                return;
            }
            var errs = prop(data, "errors");
            var subjectError = str(prop(errs, "subjectIds")) || str(prop(errs, "facultyId"));
            showFormError("The subjects were not saved. " + (subjectError || str(prop(data, "message")) || "Please try again."));
        }, function (err) {
            var p = asProblem(err);
            if (p.kind === "notconnected") { showNotConnected(); }
            showFormError("The subjects were not saved. " + problemText(p));
        }).then(function () {
            busy = false;
            saveBtn.disabled = !catalogue || !catalogue.length;
            saveBtn.textContent = "Save subjects";
        });
    }

    // ---------- start ----------
    loadList();
    loadCatalogue();
})();
