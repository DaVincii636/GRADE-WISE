/// <reference path="gw-globals.d.ts" />
/*
 * GradeWise grade appeal, student side (Views/Student/Course.cshtml).
 *
 *   1. A click on a score in the "Appeals" window (data-appeal-pick) opens the form.
 *   2. The picture box shows one file input. A picked picture becomes a thumbnail (with a remove button)
 *      and the input is ready for the next one, up to the limit.
 *   3. The fields are checked here for a quick message; the server checks everything again.
 *   4. "Submit appeal" posts the form (with the pictures) and the page reloads to show the appeal under My appeals.
 *   5. The Appeals window has two views (New appeal, My appeals), status filters and a details button per appeal.
 *
 * The page works without this script only as far as reading; sending needs it. ASCII only in this file.
 */
(function (root) {
    "use strict";

    var doc = root.document;
    var form = doc.getElementById("gw-appeal-form");
    var pickModal = doc.getElementById("gw-appeal-pick-modal");
    var formModal = doc.getElementById("gw-appeal-form-modal");
    if (!form || !pickModal || !formModal) return;

    var SENT_KEY = "gw.appeal.sent";
    var MAX_PICTURES = parseInt(form.getAttribute("data-max-pictures"), 10) || 10;
    var MAX_MB = parseInt(form.getAttribute("data-max-mb"), 10) || 5;
    var MAX_BYTES = MAX_MB * 1024 * 1024;
    var MAX_TITLE = parseInt(form.getAttribute("data-max-title"), 10) || 100;
    var MAX_TEXT = parseInt(form.getAttribute("data-max-explanation"), 10) || 1000;
    var MAX_TOTAL = MAX_PICTURES * MAX_BYTES;

    var errorBox = doc.getElementById("gw-ap-errors");
    var titleInput = doc.getElementById("gw-ap-title-input");
    var textInput = doc.getElementById("gw-ap-explanation");
    var claimedInput = doc.getElementById("gw-ap-claimed");
    var counter = doc.getElementById("gw-ap-count");
    var thumbs = doc.getElementById("gw-ap-thumbs");
    var addLabel = doc.getElementById("gw-ap-addpic");
    var fileInput = doc.getElementById("gw-ap-file");
    var picHint = doc.getElementById("gw-ap-pichint");
    var submitButton = doc.getElementById("gw-ap-submit");
    var backButton = doc.getElementById("gw-ap-back");

    /** The picked score: { score, max }. */
    var picked = null;
    /** The pictures chosen so far: [{ file, url }]. */
    var items = [];
    var sending = false;

    // ---------- small helpers ----------

    function showNumber(n) {
        return String(Math.round(n * 100) / 100);
    }

    function openModal(el, focusEl) {
        if (root.GW && root.GW.modal) root.GW.modal.open(el, focusEl ? { focus: focusEl } : undefined);
        else el.hidden = false;
    }

    function closeModal(el) {
        if (root.GW && root.GW.modal) root.GW.modal.close(el);
        else el.hidden = true;
    }

    function isAllowedName(name) {
        return /\.(jpe?g|png)$/i.test(name || "");
    }

    function sizeText(bytes) {
        return bytes >= 1048576 ? (Math.round(bytes / 104857.6) / 10) + " MB" : Math.max(1, Math.round(bytes / 1024)) + " KB";
    }

    // ---------- messages ----------

    function clearMarks() {
        var bad = form.querySelectorAll(".gw-input-bad");
        for (var i = 0; i < bad.length; i++) bad[i].classList.remove("gw-input-bad");
    }

    function showErrors(list, focusFirst) {
        if (!errorBox) return;
        errorBox.textContent = "";
        if (!list || list.length === 0) {
            errorBox.hidden = true;
            return;
        }
        if (list.length === 1) {
            errorBox.textContent = list[0];
        } else {
            var intro = doc.createElement("strong");
            intro.textContent = "Please fix these:";
            var ul = doc.createElement("ul");
            ul.className = "gw-error-list";
            for (var i = 0; i < list.length; i++) {
                var li = doc.createElement("li");
                li.textContent = list[i];
                ul.appendChild(li);
            }
            errorBox.appendChild(intro);
            errorBox.appendChild(ul);
        }
        errorBox.hidden = false;
        if (focusFirst) {
            errorBox.scrollIntoView({ block: "nearest" });
            errorBox.focus();
        }
    }

    // ---------- pictures ----------

    // Phone photos and screenshots are far bigger than a reviewer needs, and the upload is what makes sending slow.
    var LONG_SIDE = 1600;
    var QUALITY = 0.8;
    var SMALL_ENOUGH = 300 * 1024;

    /** Resolves to { blob, name }: a smaller JPG copy, or the original when that is already small or cannot be read. */
    function shrink(file, url) {
        var original = { blob: file, name: file.name };
        if (file.size <= SMALL_ENOUGH) return root.Promise.resolve(original);

        return new root.Promise(function (resolve) {
            var img = new root.Image();
            img.onerror = function () { resolve(original); };
            img.onload = function () {
                var scale = Math.min(1, LONG_SIDE / Math.max(img.naturalWidth, img.naturalHeight));
                var canvas = doc.createElement("canvas");
                canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
                canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
                var context = canvas.getContext("2d");
                if (!context || !canvas.toBlob) { resolve(original); return; }
                context.fillStyle = "#fff";   // JPG has no transparency
                context.fillRect(0, 0, canvas.width, canvas.height);
                context.drawImage(img, 0, 0, canvas.width, canvas.height);
                canvas.toBlob(function (blob) {
                    resolve(blob && blob.size < file.size
                        ? { blob: blob, name: file.name.replace(/\.[^.]+$/, "") + ".jpg" }
                        : original);
                }, "image/jpeg", QUALITY);
            };
            img.src = url;
        });
    }

    function releaseUrls() {
        for (var i = 0; i < items.length; i++) {
            if (items[i].url) root.URL.revokeObjectURL(items[i].url);
        }
    }

    function renderPictures() {
        thumbs.textContent = "";
        for (var i = 0; i < items.length; i++) {
            (function (index) {
                var item = items[index];
                var box = doc.createElement("div");
                box.className = "gw-ap-thumb";

                var img = doc.createElement("img");
                img.src = item.url;
                img.alt = "Picture " + (index + 1) + ": " + item.file.name;
                box.appendChild(img);

                var remove = doc.createElement("button");
                remove.type = "button";
                remove.className = "gw-ap-thumb-remove";
                remove.setAttribute("aria-label", "Remove picture " + (index + 1));
                remove.title = "Remove picture";
                remove.textContent = "\u00d7";
                remove.addEventListener("click", function () {
                    root.URL.revokeObjectURL(item.url);
                    items.splice(index, 1);
                    renderPictures();
                });
                box.appendChild(remove);

                var cap = doc.createElement("span");
                cap.className = "gw-ap-thumb-name";
                cap.textContent = item.file.name;
                cap.title = item.file.name + " (" + sizeText(item.file.size) + ")";
                box.appendChild(cap);

                thumbs.appendChild(box);
            })(i);
        }

        addLabel.hidden = items.length >= MAX_PICTURES;
        picHint.textContent = items.length + " of " + MAX_PICTURES + " pictures" + (items.length === 0 ? " (at least 1 is needed)" : "");
    }

    function addPicture(file) {
        if (!file) return null;

        if (!isAllowedName(file.name) || (file.type && file.type !== "image/jpeg" && file.type !== "image/png")) {
            return file.name + " is not a JPG or PNG picture.";
        }
        if (file.size <= 0) return file.name + " is empty.";
        if (file.size > MAX_BYTES) return file.name + " is larger than " + MAX_MB + " MB (" + sizeText(file.size) + ").";
        if (items.length >= MAX_PICTURES) return "You can attach up to " + MAX_PICTURES + " pictures.";

        for (var i = 0; i < items.length; i++) {
            var other = items[i].file;
            if (other.name === file.name && other.size === file.size && other.lastModified === file.lastModified) {
                return file.name + " is already attached.";
            }
        }

        var url = root.URL.createObjectURL(file);
        // shrinking starts as soon as the picture is picked, so it is usually done before Submit is clicked
        items.push({ file: file, url: url, ready: shrink(file, url) });
        return null;
    }

    fileInput.addEventListener("change", function () {
        var problems = [];
        var chosen = fileInput.files ? Array.prototype.slice.call(fileInput.files) : [];
        for (var i = 0; i < chosen.length; i++) {
            var problem = addPicture(chosen[i]);
            if (problem) problems.push(problem);
        }
        fileInput.value = "";
        renderPictures();
        showErrors(problems, false);
    });

    // ---------- open the form from the score picker ----------

    function resetForm() {
        releaseUrls();
        items = [];
        form.reset();
        clearMarks();
        showErrors([], false);
        counter.textContent = "0";
        renderPictures();
        setSending(false);
    }

    function setSending(on) {
        sending = on;
        submitButton.disabled = on;
        backButton.disabled = on;
        submitButton.textContent = on ? "Sending..." : "Submit appeal";
    }

    pickModal.addEventListener("click", function (event) {
        var target = event.target;
        var button = target && target.closest ? target.closest("[data-appeal-pick]") : null;
        if (!button) return;

        picked = {
            score: parseFloat(button.getAttribute("data-score")),
            max: parseFloat(button.getAttribute("data-max"))
        };

        resetForm();
        doc.getElementById("gw-ap-category").value = button.getAttribute("data-category") || "";
        doc.getElementById("gw-ap-assessment").value = button.getAttribute("data-assessment-id") || "";
        doc.getElementById("gw-ap-show-category").textContent = button.getAttribute("data-category") || "";
        doc.getElementById("gw-ap-show-assessment").textContent = button.getAttribute("data-assessment-name") || "";
        doc.getElementById("gw-ap-show-score").textContent = showNumber(picked.score) + " / " + showNumber(picked.max);
        doc.getElementById("gw-ap-show-max").textContent = showNumber(picked.max);

        closeModal(pickModal);
        openModal(formModal, titleInput);
    });

    backButton.addEventListener("click", function () {
        if (sending) return;
        closeModal(formModal);
        openModal(pickModal);
    });

    formModal.addEventListener("click", function (event) {
        // The little close buttons and the dark backdrop also forget what was typed.
        var target = event.target;
        if (target === formModal || (target && target.closest && target.closest("[data-modal-close]"))) {
            if (!sending) resetForm();
        }
    });

    textInput.addEventListener("input", function () {
        counter.textContent = String(textInput.value.length);
    });

    // ---------- check the fields ----------

    function check() {
        var problems = [];
        clearMarks();

        var title = titleInput.value.replace(/^\s+|\s+$/g, "");
        if (title.length === 0) {
            problems.push("Enter a title.");
            titleInput.classList.add("gw-input-bad");
        } else if (title.length > MAX_TITLE) {
            problems.push("The title must be " + MAX_TITLE + " characters or fewer.");
            titleInput.classList.add("gw-input-bad");
        }

        var text = textInput.value.replace(/^\s+|\s+$/g, "");
        if (text.length === 0) {
            problems.push("Explain why the score is wrong.");
            textInput.classList.add("gw-input-bad");
        } else if (text.length > MAX_TEXT) {
            problems.push("The explanation must be " + MAX_TEXT + " characters or fewer.");
            textInput.classList.add("gw-input-bad");
        }

        var typed = claimedInput.value.replace(/^\s+|\s+$/g, "");
        var claimed = typed.length > 0 && /^[+-]?(\d+\.?\d*|\.\d+)$/.test(typed) ? parseFloat(typed) : NaN;
        if (isNaN(claimed)) {
            problems.push("Enter the score you think is correct, as a number.");
            claimedInput.classList.add("gw-input-bad");
        } else if (picked && (claimed < 0 || claimed > picked.max)) {
            problems.push("The score you claim must be from 0 to " + showNumber(picked.max) + ".");
            claimedInput.classList.add("gw-input-bad");
        } else if (picked && Math.abs(claimed - picked.score) < 0.005) {
            problems.push("The score you claim must be different from the recorded score (" + showNumber(picked.score) + ").");
            claimedInput.classList.add("gw-input-bad");
        }

        if (items.length === 0) {
            problems.push("Attach at least 1 picture as proof.");
        }

        var total = 0;
        for (var i = 0; i < items.length; i++) total += items[i].file.size;
        if (total > MAX_TOTAL) problems.push("The pictures are too large together.");

        return problems;
    }

    // ---------- send ----------

    form.addEventListener("submit", function (event) {
        event.preventDefault();
        if (sending) return;

        var problems = check();
        if (problems.length > 0) {
            showErrors(problems, true);
            return;
        }
        showErrors([], false);

        var data = new FormData();
        var token = form.querySelector('input[name="__RequestVerificationToken"]');
        if (token) data.append("__RequestVerificationToken", token.value);
        data.append("courseId", form.elements["courseId"].value);
        data.append("category", doc.getElementById("gw-ap-category").value);
        data.append("assessmentId", doc.getElementById("gw-ap-assessment").value);
        data.append("title", titleInput.value);
        data.append("explanation", textInput.value);
        data.append("claimedScore", claimedInput.value);

        setSending(true);

        root.Promise.all(items.map(function (item) { return item.ready; })).then(function (pictures) {
            for (var i = 0; i < pictures.length; i++) data.append("pictures", pictures[i].blob, pictures[i].name);
            return root.fetch(form.getAttribute("action"), {
                method: "POST",
                body: data,
                credentials: "same-origin",
                headers: { "X-Requested-With": "XMLHttpRequest" }
            });
        }).then(function (response) {
            return response.json().then(function (json) {
                return { status: response.status, json: json };
            }, function () {
                return { status: response.status, json: null };
            });
        }).then(function (reply) {
            if (reply.json && reply.json.ok) {
                try { root.sessionStorage.setItem(SENT_KEY, reply.json.message || "Your appeal was sent."); } catch (e) { /* no storage: no toast after the reload */ }
                releaseUrls();
                root.location.reload();
                return;
            }

            setSending(false);
            if (reply.json && reply.json.errors && reply.json.errors.length) {
                showErrors(reply.json.errors, true);
            } else if (reply.status === 401 || reply.status === 403) {
                showErrors(["Your session ended. Sign in again, then send the appeal."], true);
            } else {
                showErrors(["The appeal could not be sent. Reload the page and try again."], true);
            }
        }).catch(function () {
            setSending(false);
            showErrors(["The appeal could not be sent. Check your connection and try again."], true);
        });
    });

    // ---------- the Appeals window: views, filters, details ----------

    var viewTabs = [].slice.call(pickModal.querySelectorAll("[data-ap-view]"));

    function showView(id) {
        viewTabs.forEach(function (tab) {
            var on = tab.getAttribute("data-ap-view") === id;
            tab.setAttribute("aria-selected", on ? "true" : "false");
            tab.tabIndex = on ? 0 : -1;
            doc.getElementById(tab.getAttribute("data-ap-view")).hidden = !on;
        });
    }

    function showMine() {
        showView("gw-my-appeals");
        if (pickModal.hidden) openModal(pickModal, doc.getElementById("gw-ap-tab-mine"));
    }

    pickModal.addEventListener("click", function (event) {
        var button = event.target.closest ? event.target.closest("button") : null;
        if (!button) return;

        if (button.hasAttribute("data-ap-view")) {
            showView(button.getAttribute("data-ap-view"));
        } else if (button.hasAttribute("data-ap-filter")) {
            var wanted = button.getAttribute("data-ap-filter");
            var shown = 0;
            [].forEach.call(pickModal.querySelectorAll("[data-ap-filter]"), function (f) {
                f.setAttribute("aria-pressed", f === button ? "true" : "false");
            });
            [].forEach.call(pickModal.querySelectorAll("[data-ap-status]"), function (item) {
                item.hidden = wanted !== "all" && item.getAttribute("data-ap-status") !== wanted;
                if (!item.hidden) shown++;
            });
            doc.getElementById("gw-ap-none").hidden = shown > 0;
        } else if (button.hasAttribute("data-ap-more")) {
            var open = button.getAttribute("aria-expanded") !== "true";
            button.setAttribute("aria-expanded", open ? "true" : "false");
            button.textContent = open ? "Hide details" : "View details";
            doc.getElementById(button.getAttribute("aria-controls")).hidden = !open;
        }
    });

    // Left and right arrows move between the two views.
    pickModal.addEventListener("keydown", function (event) {
        var index = viewTabs.indexOf(event.target);
        if (index === -1 || (event.key !== "ArrowLeft" && event.key !== "ArrowRight")) return;
        var next = viewTabs[(index + 1) % viewTabs.length];
        showView(next.getAttribute("data-ap-view"));
        next.focus();
        event.preventDefault();
    });

    // Approved / rejected notices link to #gw-my-appeals?appeal={id}: open the window on My appeals, show that appeal's
    // details, then drop the hash and the id so the same notice can open it again.
    function openFromHash() {
        if (root.location.hash !== "#gw-my-appeals") return;
        showMine();

        var match = /[?&]appeal=([^&]+)/.exec(root.location.search);
        var appealId = match ? decodeURIComponent(match[1]) : "";
        if (appealId) {
            var panel = doc.getElementById("gw-ap-detail-" + appealId);
            var more = panel ? pickModal.querySelector('[data-ap-more][aria-controls="gw-ap-detail-' + appealId + '"]') : null;
            if (panel && more) {
                // make sure the filter is not hiding it, then expand it
                var all = pickModal.querySelector('[data-ap-filter="all"]');
                if (all && all.getAttribute("aria-pressed") !== "true") all.click();
                if (more.getAttribute("aria-expanded") !== "true") more.click();
                var item = more.closest ? more.closest(".gw-ap-item") : null;
                if (item && item.scrollIntoView) item.scrollIntoView({ block: "nearest" });
            }
        }
        root.history.replaceState(null, "", root.location.pathname + root.location.search.replace(/([?&])appeal=[^&]*&?/, "$1").replace(/[?&]$/, ""));
    }

    root.addEventListener("hashchange", openFromHash);
    openFromHash();

    // ---------- confirmation after the reload ----------

    try {
        var sent = root.sessionStorage.getItem(SENT_KEY);
        if (sent) {
            root.sessionStorage.removeItem(SENT_KEY);
            if (root.GW && root.GW.toast) root.GW.toast("success", sent, { title: "Appeal sent" });
            showMine();
        }
    } catch (e) {
        // sessionStorage is blocked: the new appeal still shows under My appeals
    }

    renderPictures();
})(window);
