/* Shared list look for the Admin pages (Students, Programs, Subjects, Faculty, Sections), matching Accounts:
   tabs with counts, tinted filter bar, page controls, sorting and avatars.
   Each page's own script still loads, searches and draws the rows; this script only arranges what was drawn. */
(function () {
    "use strict";

    function el(tag, className, text) {
        var node = document.createElement(tag);
        if (className) { node.className = className; }
        if (text !== undefined) { node.textContent = text; }
        return node;
    }

    function cellText(row, index) {
        var cell = row.cells[index];
        if (!cell) { return ""; }
        // skip the lines that are only shown on phones
        var main = cell.querySelector(".gw-stu-name, .gw-fac-name, strong");
        return (main || cell.firstElementChild || cell).textContent.trim();
    }

    function badgeIs(index, label) {
        return function (row) { return row.cells[index].textContent.trim() === label; };
    }

    var PAGES = {
        "gw-students": {
            rows: "[data-stu-rows]", noun: "students", avatar: { cell: 1, tone: "student" },
            tabs: [["All"], ["Active", badgeIs(5, "Active")], ["Disabled", badgeIs(5, "Disabled")]],
            sorts: [["Name, A to Z", 1, 1], ["Name, Z to A", 1, -1], ["Student No.", 0, 1], ["Year level", 4, 1]]
        },
        "gw-programs": {
            rows: "[data-prg-rows]", noun: "programs", search: "Code or program name",
            tabs: [["All"], ["Offered", badgeIs(5, "Offered")], ["Not offered", badgeIs(5, "Not offered")]],
            sorts: [["Code, A to Z", 0, 1], ["Name, A to Z", 1, 1], ["Most students", 3, -1]]
        },
        "gw-subjects": {
            rows: "[data-sub-rows]", noun: "subjects",
            tabs: [["All"], ["Offered", badgeIs(5, "Offered")], ["Not offered", badgeIs(5, "Not offered")]],
            sorts: [["Code, A to Z", 0, 1], ["Title, A to Z", 1, 1], ["Most classes", 4, -1]]
        },
        "gw-faculty": {
            rows: "[data-fac-rows]", noun: "faculty", avatar: { cell: 0, tone: "faculty" },
            tabs: [["All"],
                ["With subjects", function (row) { return !!row.cells[1].querySelector("li"); }],
                ["Without subjects", function (row) { return !row.cells[1].querySelector("li"); }]],
            sorts: [["Name, A to Z", 0, 1], ["Name, Z to A", 0, -1], ["Most classes", 2, -1]]
        },
        "gw-sections": {
            rows: "[data-sec-rows]", noun: "sections",
            tabs: [["All"],
                ["With students", function (row) { return Number(row.cells[5].textContent) > 0; }],
                ["Empty", function (row) { return Number(row.cells[5].textContent) === 0; }]],
            sorts: [["Section, A to Z", 0, 1], ["Year level", 2, 1], ["Most enrolled", 5, -1]]
        }
    };

    Object.keys(PAGES).forEach(function (id) {
        var root = document.getElementById(id);
        if (root) { enhance(root, PAGES[id]); }
    });

    function enhance(root, config) {
        var body = root.querySelector(config.rows);
        if (!body) { return; }
        var wrap = body.closest(".gw-table-wrap");
        var panel = body.closest(".gw-panel");
        var head = panel.querySelector(".gw-panel-head");
        var table = body.closest("table");
        var state = { tab: 0, page: 1, size: 10, sort: 0 };
        var drawn = 0;

        panel.classList.add("gw-list");
        table.classList.add("gw-list-table");

        // ----- tabs and filter bar -----
        var top = el("div", "gw-panel-body gw-list-top");
        var tabs = el("div", "gw-list-tabs");
        tabs.setAttribute("role", "group");
        tabs.setAttribute("aria-label", "Show " + config.noun);
        var tabButtons = config.tabs.map(function (tab, index) {
            var button = el("button", "gw-list-tab", tab[0] + " ");
            button.type = "button";
            button.appendChild(el("span", "gw-list-tab-count", "0"));
            button.addEventListener("click", function () { state.tab = index; state.page = 1; arrange(); });
            tabs.appendChild(button);
            return button;
        });
        top.appendChild(tabs);

        var bar = panel.querySelector(".gw-catalog-controls, .gw-stu-controls");
        var ownSearch = null;
        if (bar) {
            bar.classList.remove("gw-panel-body");
        } else {
            // this page has no search of its own, so the bar searches the drawn rows
            bar = el("div", "");
            var box = el("div", "gw-catalog-search");
            var label = el("label", "", "Search");
            label.htmlFor = id() + "-search";
            ownSearch = el("input", "gw-inline-select");
            ownSearch.type = "search";
            ownSearch.id = label.htmlFor;
            ownSearch.placeholder = config.search;
            ownSearch.autocomplete = "off";
            ownSearch.addEventListener("input", function () { state.page = 1; arrange(); });
            box.appendChild(label);
            box.appendChild(ownSearch);
            bar.appendChild(box);
        }
        bar.classList.add("gw-list-filters");

        var clear = el("button", "gw-btn gw-btn-small gw-btn-outline", "Clear filters");
        clear.type = "button";
        clear.addEventListener("click", function () {
            state.tab = 0;
            state.page = 1;
            Array.prototype.forEach.call(bar.querySelectorAll("input[type=search], select"), function (field) {
                if (field.disabled || field.id === "gw-sec-term") { return; }   // the term is a choice, not a filter
                if (field.tagName === "SELECT") { field.selectedIndex = 0; } else { field.value = ""; }
                field.dispatchEvent(new Event(field.tagName === "SELECT" ? "change" : "input", { bubbles: true }));
            });
            arrange();
        });
        bar.insertBefore(clear, bar.querySelector(".gw-catalog-count, .gw-stu-count"));
        top.appendChild(bar);
        head.parentNode.insertBefore(top, head.nextSibling);

        // ----- page and sort controls -----
        var result = el("div", "gw-list-resultbar");
        var pager = el("div", "gw-list-pager");
        var range = el("span", "gw-list-range");
        range.setAttribute("aria-live", "polite");
        var previous = pageButton("\u2039", "Previous page", -1);
        var next = pageButton("\u203a", "Next page", 1);
        pager.appendChild(range);
        pager.appendChild(previous);
        pager.appendChild(next);
        var sortBox = el("div", "gw-list-sortbox");
        addSelect("Sort by", "sort", config.sorts.map(function (s, i) { return [s[0], i]; }));
        addSelect("Show", "size", [["10", 10], ["25", 25], ["50", 50]]);
        result.appendChild(pager);
        result.appendChild(sortBox);
        wrap.parentNode.insertBefore(result, wrap);

        var none = el("p", "gw-list-none", "No " + config.noun + " in this view.");
        wrap.parentNode.insertBefore(none, wrap.nextSibling);

        function id() { return root.id; }

        function pageButton(symbol, label, step) {
            var button = el("button", "gw-list-pagebtn", symbol);
            button.type = "button";
            button.title = label;
            button.setAttribute("aria-label", label);
            button.addEventListener("click", function () { state.page += step; arrange(); });
            return button;
        }

        function addSelect(text, key, options) {
            var label = el("label", "", text);
            var select = el("select", "gw-inline-select");
            label.htmlFor = select.id = id() + "-list-" + key;
            options.forEach(function (o) { select.appendChild(new Option(o[0], o[1])); });
            select.addEventListener("change", function () {
                state[key] = Number(select.value);
                state.page = 1;
                arrange();
            });
            sortBox.appendChild(label);
            sortBox.appendChild(select);
        }

        function addAvatar(row) {
            var cell = row.cells[config.avatar.cell];
            if (!cell || cell.querySelector(".gw-list-person")) { return; }
            var parts = cellText(row, config.avatar.cell).split(/[\s,]+/).filter(Boolean);
            var initials = parts.length ? (parts[0].charAt(0) + (parts.length > 1 ? parts[parts.length - 1].charAt(0) : "")) : "?";
            var person = el("div", "gw-list-person");
            var avatar = el("span", "gw-list-avatar gw-list-avatar-" + config.avatar.tone, initials.toUpperCase());
            avatar.setAttribute("aria-hidden", "true");
            var text = el("span", "gw-list-person-text");
            while (cell.firstChild) { text.appendChild(cell.firstChild); }
            person.appendChild(avatar);
            person.appendChild(text);
            cell.appendChild(person);
        }

        function arrange() {
            var rows = Array.prototype.slice.call(body.rows);
            rows.forEach(function (row) {
                if (!row.hasAttribute("data-list-order")) { row.setAttribute("data-list-order", drawn++); }
                if (config.avatar) { addAvatar(row); }
            });

            var sort = config.sorts[state.sort];
            rows.sort(function (a, b) {
                var order = cellText(a, sort[1]).localeCompare(cellText(b, sort[1]), undefined, { numeric: true });
                return order * sort[2] || a.getAttribute("data-list-order") - b.getAttribute("data-list-order");
            });

            var term = ownSearch ? ownSearch.value.trim().toLowerCase() : "";
            var found = rows.filter(function (row) {
                return !term || (cellText(row, 0) + " " + cellText(row, 1)).toLowerCase().indexOf(term) !== -1;
            });
            config.tabs.forEach(function (tab, index) {
                var count = tab[1] ? found.filter(tab[1]).length : found.length;
                tabButtons[index].lastChild.textContent = count;
                tabButtons[index].setAttribute("aria-pressed", String(index === state.tab));
            });

            var test = config.tabs[state.tab][1];
            var matches = test ? found.filter(test) : found;
            var pages = Math.max(1, Math.ceil(matches.length / state.size));
            state.page = Math.min(Math.max(1, state.page), pages);
            var start = (state.page - 1) * state.size;
            var shown = matches.slice(start, start + state.size);

            observer.disconnect();
            rows.forEach(function (row) {
                row.hidden = shown.indexOf(row) === -1;
                body.appendChild(row);
            });
            observer.observe(body, { childList: true });

            range.textContent = matches.length
                ? (start + 1) + "\u2013" + (start + shown.length) + " of " + matches.length + " " + config.noun
                : "0 " + config.noun;
            previous.disabled = state.page === 1;
            next.disabled = state.page === pages;
            result.hidden = wrap.hidden;
            none.hidden = wrap.hidden || matches.length > 0;
        }

        var observer = new MutationObserver(function () { arrange(); });
        new MutationObserver(function () { arrange(); }).observe(wrap, { attributes: true, attributeFilter: ["hidden"] });
        arrange();
    }
}());
