use super::*;

#[test]
fn blank_areas_never_offer_browser_or_editing_commands() {
    for name in [
        "back",
        "forward",
        "reload",
        "saveAs",
        "print",
        "inspect",
        "copy",
        "selectAll",
    ] {
        assert!(!editing_command(name, true, false, false), "{name}");
    }
}

#[test]
fn selected_text_only_offers_copy_and_select_all() {
    for name in ["copy", "selectAll"] {
        assert!(editing_command(name, true, false, true), "{name}");
    }
    for name in [
        "cut",
        "paste",
        "undo",
        "redo",
        "reload",
        "print",
        "searchWeb",
        "",
    ] {
        assert!(!editing_command(name, true, false, true), "{name}");
    }
}

#[test]
fn editing_fields_keep_only_native_edit_actions() {
    for selection in [false, true] {
        for name in ["undo", "redo", "cut", "copy", "paste", "selectAll"] {
            assert!(editing_command(name, true, true, selection), "{name}");
        }
        for name in [
            "back",
            "reload",
            "saveAs",
            "print",
            "inspect",
            "emoji",
            "searchWeb",
            "unknown",
        ] {
            assert!(!editing_command(name, true, true, selection), "{name}");
        }
    }
}

#[test]
fn submenus_and_separators_cannot_smuggle_commands() {
    for editable in [false, true] {
        for selection in [false, true] {
            for name in ["copy", "paste", "selectAll", "moreTools"] {
                assert!(!editing_command(name, false, editable, selection), "{name}");
            }
        }
    }
}
