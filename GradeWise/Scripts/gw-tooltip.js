// GradeWise: one hover tooltip for the whole system.
// Every element with a title="..." attribute (including ones built later by page scripts) shows the same dark
// tooltip as the Analytics / progress-history charts (class gw-tip in Content/Site.css) instead of the browser's
// plain one. The text is moved from title to data-gw-tip so the browser's own tooltip never appears, and an
// aria-label is added when the element has no other accessible name (icon-only buttons and links).
// The chart tooltips (.gw-hit[data-tooltip]) keep their own script and already look the same.

(function () {
    "use strict";

    var SKIP = "svg, svg *, script, style, head, title, meta, link";
    var tip = null;
    var current = null;
    var finePointer = true;

    function isElement(node) { return node && node.nodeType === 1; }

    /** @param {Element} el */
    function convert(el) {
        var text = el.getAttribute("title");
        if (text === null) { return; }
        if (el.matches && el.matches(SKIP)) { return; }
        el.removeAttribute("title");
        text = text.replace(/\s+/g, " ").trim();
        if (!text) { return; }
        el.setAttribute("data-gw-tip", text);
        var named = el.hasAttribute("aria-label") || el.hasAttribute("aria-labelledby") || (el.textContent || "").trim() !== "";
        if (!named && !el.querySelector("img[alt]:not([alt=''])")) { el.setAttribute("aria-label", text); }
    }

    /** @param {ParentNode} root */
    function convertAll(root) {
        if (isElement(root) && root.hasAttribute("title")) { convert(/** @type {Element} */ (root)); }
        var found = root.querySelectorAll ? root.querySelectorAll("[title]") : [];
        for (var i = 0; i < found.length; i++) { convert(found[i]); }
    }

    function ensureTip() {
        if (tip) { return tip; }
        tip = document.createElement("div");
        tip.className = "gw-tip gw-tip-global";
        tip.setAttribute("role", "tooltip");
        tip.id = "gw-global-tip";
        tip.hidden = true;
        document.body.appendChild(tip);
        return tip;
    }

    /** @param {Element} el */
    function place(el) {
        var t = ensureTip();
        var r = el.getBoundingClientRect();
        var w = t.offsetWidth, h = t.offsetHeight;
        var gap = 8, edge = 8;
        var left = r.left + r.width / 2 - w / 2;
        left = Math.max(edge, Math.min(left, window.innerWidth - w - edge));
        var top = r.top - h - gap;
        if (top < edge) { top = r.bottom + gap; }
        t.style.left = left + "px";
        t.style.top = top + "px";
    }

    /** @param {Element} el */
    function show(el) {
        var text = el.getAttribute("data-gw-tip");
        if (!text) { return; }
        var t = ensureTip();
        current = el;
        t.textContent = text;
        t.hidden = false;
        el.setAttribute("aria-describedby", t.id);
        place(el);
    }

    function hide() {
        if (current) { current.removeAttribute("aria-describedby"); }
        current = null;
        if (tip) { tip.hidden = true; }
    }

    /** @param {EventTarget | null} node */
    function owner(node) {
        return isElement(node) && /** @type {Element} */ (node).closest ? /** @type {Element} */ (node).closest("[data-gw-tip]") : null;
    }

    document.addEventListener("mouseover", function (e) {
        if (!finePointer) { return; }
        var el = owner(e.target);
        if (el === current) { return; }
        if (!el) { hide(); return; }
        show(el);
    });
    document.addEventListener("mouseout", function (e) {
        var to = /** @type {MouseEvent} */ (e).relatedTarget;
        if (current && !(isElement(to) && current.contains(/** @type {Node} */ (to)))) { hide(); }
    });
    document.addEventListener("focusin", function (e) {
        var el = owner(e.target);
        if (el && el.matches(":focus-visible")) { show(el); }
    });
    document.addEventListener("focusout", hide);
    document.addEventListener("mousedown", hide);
    document.addEventListener("keydown", function (e) { if (e.key === "Escape") { hide(); } });
    window.addEventListener("scroll", hide, true);
    window.addEventListener("resize", hide);
    document.addEventListener("touchstart", function () { finePointer = false; hide(); }, { passive: true });

    function start() {
        convertAll(document);
        new MutationObserver(function (list) {
            for (var i = 0; i < list.length; i++) {
                var m = list[i];
                if (m.type === "attributes") { if (isElement(m.target)) { convert(/** @type {Element} */ (m.target)); } continue; }
                for (var j = 0; j < m.addedNodes.length; j++) {
                    var n = m.addedNodes[j];
                    if (isElement(n)) { convertAll(/** @type {Element} */ (n)); }
                }
            }
        }).observe(document.documentElement, { subtree: true, childList: true, attributes: true, attributeFilter: ["title"] });
    }

    if (document.readyState === "loading") { document.addEventListener("DOMContentLoaded", start); } else { start(); }
})();
