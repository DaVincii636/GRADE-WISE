/// <reference path="gw-globals.d.ts" />
/*
 * GradeWise grade appeal review, faculty side (Views/Faculty/_AppealReview.cshtml, used by the class record and the
 * single assessment page).
 *
 *   1. "Approve and save" checks the correct score (0 to the highest possible score); "Reject" needs a reason.
 *   2. Both ask for confirmation first, and say so when typed score changes on the page would be lost.
 *   3. A proof picture opens in a large viewer (previous / next, Esc closes) instead of a new tab.
 *
 * The server checks everything again (ownership, pending state, range, reason). Without this script the buttons
 * still post and the pictures open in a new tab. ES5 only and ASCII only.
 */
(function (root) {
    "use strict";

    var doc = root.document;
    var forms = [].slice.call(doc.querySelectorAll("form[data-apr-form]"));
    if (!forms.length) { return; }

    var GW = root.GW || {};

    function num(text) {
        var t = (text || "").replace(/^\s+|\s+$/g, "");
        if (t === "" || !/^-?\d*\.?\d+(e[-+]?\d+)?$/i.test(t)) { return NaN; }
        return parseFloat(t);
    }

    function fmt(n) {
        return String(Math.round(n * 100) / 100);
    }

    // ---------- the page's own score form: warn before its typed changes are lost ----------

    function unsavedScores() {
        var pageForm = doc.getElementById("score-form") || doc.getElementById("assessment-form");
        if (!pageForm) { return false; }
        var inputs = pageForm.querySelectorAll("input[type=number], input[type=text]");
        for (var i = 0; i < inputs.length; i++) {
            if (inputs[i].value !== inputs[i].defaultValue) { return true; }
        }
        return false;
    }

    // ---------- one review window ----------

    function setup(form) {
        var errors = form.querySelector("[data-apr-errors]");
        var scoreInput = form.querySelector("[data-apr-score]");
        var replyInput = form.querySelector("[data-apr-reply]");
        var counter = form.querySelector("[data-apr-count]");
        var max = parseFloat(form.getAttribute("data-max")) || 0;
        var maxReply = parseInt(form.getAttribute("data-max-reply"), 10) || 1000;
        var student = form.getAttribute("data-student") || "the student";
        var current = form.getAttribute("data-recorded") || "";
        var busy = false;

        function showErrors(list) {
            if (!errors) { return; }
            errors.textContent = "";
            if (!list.length) { errors.hidden = true; return; }
            if (list.length === 1) {
                errors.textContent = list[0];
            } else {
                var ul = doc.createElement("ul");
                ul.className = "gw-error-list";
                for (var i = 0; i < list.length; i++) {
                    var li = doc.createElement("li");
                    li.textContent = list[i];
                    ul.appendChild(li);
                }
                errors.appendChild(ul);
            }
            errors.hidden = false;
            errors.scrollIntoView({ block: "nearest" });
        }

        function mark(input, bad) {
            if (!input) { return; }
            if (bad) {
                input.classList.add("gw-input-bad");
                input.setAttribute("aria-invalid", "true");
            } else {
                input.classList.remove("gw-input-bad");
                input.removeAttribute("aria-invalid");
            }
        }

        if (replyInput && counter) {
            replyInput.addEventListener("input", function () {
                counter.textContent = String(replyInput.value.length);
                mark(replyInput, false);
            });
        }
        if (scoreInput) {
            scoreInput.addEventListener("input", function () { mark(scoreInput, false); });
        }

        form.addEventListener("submit", function (e) {
            var button = e.submitter || form.querySelector("[data-apr-action=approve]") || form.querySelector("[data-apr-action=reject]");
            var action = button ? button.getAttribute("data-apr-action") : "approve";
            e.preventDefault();
            if (busy) { return; }

            var problems = [];
            var reply = replyInput ? replyInput.value.replace(/^\s+|\s+$/g, "") : "";
            var score = NaN;

            mark(scoreInput, false);
            mark(replyInput, false);

            if (action === "reject") {
                if (!reply) { problems.push("Enter the reason for rejecting this appeal."); mark(replyInput, true); }
            } else {
                score = scoreInput ? num(scoreInput.value) : NaN;
                if (isNaN(score)) { problems.push("Enter the correct score as a number."); mark(scoreInput, true); }
                else if (score < 0 || score > max + 0.0000001) { problems.push("The correct score must be from 0 to " + fmt(max) + "."); mark(scoreInput, true); }
            }
            if (reply.length > maxReply) { problems.push("The reply must be " + maxReply + " characters or fewer."); mark(replyInput, true); }

            showErrors(problems);
            if (problems.length) {
                var firstBad = form.querySelector(".gw-input-bad");
                if (firstBad) { firstBad.focus(); }
                return;
            }

            var paragraphs = [];
            if (action === "reject") {
                paragraphs.push([{ text: "The score stays " }, { text: current, bold: true }, { text: ". " + student + " sees your reason." }]);
            } else {
                paragraphs.push([{ text: student + "'s score becomes " }, { text: fmt(score), bold: true }, { text: " (now " + current + "). PS and totals are recalculated." }]);
            }
            if (unsavedScores()) {
                paragraphs.push([{ text: "Score changes you typed on this page and did not save will be lost.", bold: true }]);
            }

            var ask = GW.confirm
                ? GW.confirm({
                    title: action === "reject" ? "Reject this appeal?" : "Approve and save?",
                    paragraphs: paragraphs,
                    okText: action === "reject" ? "Reject" : "Approve and save",
                    tone: action === "reject" ? "danger" : ""
                })
                : { then: function (fn) { fn(root.confirm(action === "reject" ? "Reject this appeal?" : "Approve and save?")); } };

            ask.then(function (ok) {
                if (!ok) { return; }
                busy = true;
                if (button && button.getAttribute("formaction")) { form.action = button.getAttribute("formaction"); }
                var buttons = form.querySelectorAll("button[type=submit]");
                for (var i = 0; i < buttons.length; i++) { buttons[i].disabled = true; }
                if (button) { button.classList.add("gw-busy"); }
                doc.documentElement.classList.add("gw-loading");
                HTMLFormElement.prototype.submit.call(form);
            });
        });
    }

    for (var f = 0; f < forms.length; f++) { setup(forms[f]); }

    // ---------- picture viewer ----------

    var viewer = null;
    var viewerImg = null;
    var viewerCount = null;
    var viewerOpen = null;
    var prevBtn = null;
    var nextBtn = null;
    var pictures = [];
    var index = 0;

    function buildViewer() {
        // Same close icon as the other windows on the page.
        var icon = doc.querySelector(".gw-modal-close img");
        var closeMark = icon ? '<img src="' + icon.getAttribute("src") + '" alt="" width="20" height="20" />' : "&times;";

        viewer = doc.createElement("div");
        viewer.className = "gw-modal-backdrop gw-apr-viewer";
        viewer.hidden = true;
        viewer.innerHTML =
            '<div class="gw-apr-viewer-card" role="dialog" aria-modal="true" aria-label="Proof picture">' +
            '  <div class="gw-apr-viewer-bar">' +
            '    <span class="gw-apr-viewer-count" aria-live="polite"></span>' +
            '    <a class="gw-btn gw-btn-small gw-btn-outline gw-apr-viewer-open" target="_blank" rel="noopener" data-no-progress>Open full size</a>' +
            '    <button type="button" class="gw-iconbtn gw-modal-close" data-modal-close aria-label="Close" title="Close">' + closeMark + '</button>' +
            '  </div>' +
            '  <div class="gw-apr-viewer-stage">' +
            '    <button type="button" class="gw-apr-viewer-nav gw-apr-viewer-prev" aria-label="Previous picture">&lsaquo;</button>' +
            '    <img class="gw-apr-viewer-img" alt="" />' +
            '    <button type="button" class="gw-apr-viewer-nav gw-apr-viewer-next" aria-label="Next picture">&rsaquo;</button>' +
            '  </div>' +
            '</div>';
        doc.body.appendChild(viewer);

        viewerImg = viewer.querySelector(".gw-apr-viewer-img");
        viewerCount = viewer.querySelector(".gw-apr-viewer-count");
        viewerOpen = viewer.querySelector(".gw-apr-viewer-open");
        prevBtn = viewer.querySelector(".gw-apr-viewer-prev");
        nextBtn = viewer.querySelector(".gw-apr-viewer-next");

        prevBtn.addEventListener("click", function () { show(index - 1); });
        nextBtn.addEventListener("click", function () { show(index + 1); });
        viewer.addEventListener("keydown", function (e) {
            if (e.key === "ArrowLeft") { e.preventDefault(); show(index - 1); }
            else if (e.key === "ArrowRight") { e.preventDefault(); show(index + 1); }
        });
    }

    function show(i) {
        if (!pictures.length) { return; }
        index = (i + pictures.length) % pictures.length;
        var href = pictures[index].getAttribute("href");
        var thumb = pictures[index].querySelector("img");
        viewerImg.src = href;
        viewerImg.alt = thumb ? thumb.alt : "Proof picture";
        viewerOpen.href = href;
        viewerCount.textContent = "Picture " + (index + 1) + " of " + pictures.length;
        var several = pictures.length > 1;
        prevBtn.hidden = !several;
        nextBtn.hidden = !several;
    }

    doc.addEventListener("click", function (e) {
        var target = e.target;
        if (!(target instanceof Element)) { return; }
        var link = target.closest("a[data-apr-zoom]");
        if (!link || e.ctrlKey || e.metaKey || e.shiftKey || e.button !== 0) { return; }
        e.preventDefault();

        if (!viewer) { buildViewer(); }
        var group = link.closest(".gw-apr-thumbs");
        pictures = group ? [].slice.call(group.querySelectorAll("a[data-apr-zoom]")) : [link];
        show(Math.max(0, pictures.indexOf(link)));

        if (GW.modal && GW.modal.open) { GW.modal.open(viewer, { focus: viewer.querySelector(".gw-modal-close") }); }
        else { viewer.hidden = false; }
    });
})(window);
