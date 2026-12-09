/// <reference path="gw-globals.d.ts" />
// Faculty > Create course page (Views/Faculty/CreateCourse.cshtml).
// Same field behavior as the admin Add user page: a required field turns red (dashed orange
// border, pale fill) with a message under it once it is left empty, or when Create course is pressed.

(function () {
    var formEl = document.getElementById("course-form");
    if (!(formEl instanceof HTMLFormElement)) { return; }
    var form = formEl;

    /** @param {string} id @returns {HTMLInputElement} */
    function requireInput(id) {
        var el = document.getElementById(id);
        if (!(el instanceof HTMLInputElement)) { throw new Error("Create course page: #" + id + " is missing or is the wrong kind of element."); }
        return el;
    }
    /** @param {string} id @returns {HTMLSelectElement} */
    function requireSelect(id) {
        var el = document.getElementById(id);
        if (!(el instanceof HTMLSelectElement)) { throw new Error("Create course page: #" + id + " is missing or is the wrong kind of element."); }
        return el;
    }
    /** @param {string} id @returns {HTMLButtonElement} */
    function requireButton(id) {
        var el = document.getElementById(id);
        if (!(el instanceof HTMLButtonElement)) { throw new Error("Create course page: #" + id + " is missing or is the wrong kind of element."); }
        return el;
    }

    var code = requireInput("code");
    var name = requireInput("name");
    var section = requireSelect("section");
    var term = requireSelect("term");
    var submit = requireButton("course-submit");

    var MAX_CODE = code.maxLength > 0 ? code.maxLength : 20;
    var MAX_NAME = name.maxLength > 0 ? name.maxLength : 100;

    /** @type {Record<string, boolean>} fields the user has left at least once */
    var touched = {};
    var tried = false;

    /** @param {string | null | undefined} value */
    function clean(value) { return (value || "").replace(/\s+/g, " ").trim(); }

    /**
     * Shows (or clears) the message under a field and marks the field invalid.
     * @param {HTMLElement} input
     * @param {string} text  "" clears the message
     */
    function showError(input, text) {
        var errorEl = document.getElementById(input.id + "-error");
        if (!errorEl) { return; }
        errorEl.textContent = text || "";
        errorEl.hidden = !text;
        input.classList.toggle("gw-input-bad", !!text);
        input.setAttribute("aria-invalid", text ? "true" : "false");
    }

    /** @returns {string} */
    function codeProblem() {
        var v = clean(code.value);
        if (!v) { return "Enter the course code."; }
        if (v.length > MAX_CODE) { return "The course code must be " + MAX_CODE + " characters or fewer."; }
        return "";
    }

    /** @returns {string} */
    function nameProblem() {
        var v = clean(name.value);
        if (!v) { return "Enter the course name."; }
        if (v.length > MAX_NAME) { return "The course name must be " + MAX_NAME + " characters or fewer."; }
        return "";
    }

    /** @returns {string} */
    function termProblem() {
        return term.value ? "" : "Choose a term.";
    }

    /** @param {HTMLElement} input @param {string} key @param {string} problem */
    function show(input, key, problem) {
        showError(input, (touched[key] || tried) ? problem : "");
        return !problem;
    }

    function validateCode() { return show(code, "code", codeProblem()); }
    function validateName() { return show(name, "name", nameProblem()); }
    function validateTerm() { return show(term, "term", termProblem()); }

    code.addEventListener("input", validateCode);
    code.addEventListener("blur", function () { code.value = clean(code.value); touched.code = true; validateCode(); });
    name.addEventListener("input", validateName);
    name.addEventListener("blur", function () { name.value = clean(name.value); touched.name = true; validateName(); });
    term.addEventListener("change", function () { touched.term = true; validateTerm(); });
    term.addEventListener("blur", function () { touched.term = true; validateTerm(); });
    section.addEventListener("change", function () { showError(section, ""); });

    form.addEventListener("submit", function (e) {
        tried = true;
        code.value = clean(code.value);
        name.value = clean(name.value);
        var okCode = validateCode();
        var okName = validateName();
        var okTerm = validateTerm();
        if (!(okCode && okName && okTerm)) {
            e.preventDefault();
            var bad = form.querySelector('[aria-invalid="true"]');
            if (bad instanceof HTMLElement) { bad.focus(); }
            return;
        }
        submit.disabled = true;   // send once
        submit.textContent = "Creating course...";
    });

    // After a failed save the server's reasons are listed at the top; also mark the fields they are about.
    if (form.getAttribute("data-server-errors") === "true") {
        tried = true;
        validateCode();
        validateName();
        validateTerm();
        var alertBox = document.querySelector(".gw-error-list");
        if (alertBox) {
            var items = alertBox.querySelectorAll("li");
            for (var i = 0; i < items.length; i++) {
                var reason = clean(items[i].textContent);
                if (/section/i.test(reason)) { showError(section, reason); }
                else if (/term/i.test(reason) && termProblem() === "") { showError(term, reason); }
                else if (/code/i.test(reason) && codeProblem() === "") { showError(code, reason); }
            }
        }
        var firstBad = form.querySelector('[aria-invalid="true"]');
        if (firstBad instanceof HTMLElement) { firstBad.focus(); }
    }
})();
