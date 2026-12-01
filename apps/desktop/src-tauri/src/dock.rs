//! The Dock icon's own menu on macOS (right click on BitPull in the Dock), as Cursor has: a new window,
//! a new chat, Projects and the latest agents. Tauri has no API for it, so the app's delegate gets the
//! `applicationDockMenu:` method that macOS asks each time the menu opens; the items call back into BitPull.

use objc2::rc::Retained;
use objc2::runtime::{AnyClass, AnyObject, Imp, Sel};
use objc2::{ffi, msg_send, sel, MainThreadOnly};
use objc2_app_kit::{NSApplication, NSMenu, NSMenuItem};
use objc2_foundation::{MainThreadMarker, NSString};
use std::sync::{Mutex, OnceLock};

#[derive(Clone)]
pub enum Item<A: Clone> {
    Action(String, A),
    Heading(String),
    Separator,
}

type Build = Box<dyn Fn() -> Vec<Item<crate::DockAction>> + Send + Sync>;
type Run = Box<dyn Fn(crate::DockAction) + Send + Sync>;

static BUILD: OnceLock<Build> = OnceLock::new();
static RUN: OnceLock<Run> = OnceLock::new();
/// The items of the menu shown last: a click finds its action by the item's number.
static SHOWN: Mutex<Vec<Item<crate::DockAction>>> = Mutex::new(Vec::new());

unsafe extern "C-unwind" fn dock_menu(this: *mut AnyObject, _cmd: Sel, _app: *mut AnyObject) -> *mut AnyObject {
    let Some(mtm) = MainThreadMarker::new() else { return std::ptr::null_mut() };
    let Some(build) = BUILD.get() else { return std::ptr::null_mut() };
    let items = build();
    let menu = NSMenu::new(mtm);
    for (i, item) in items.iter().enumerate() {
        match item {
            Item::Separator => menu.addItem(&NSMenuItem::separatorItem(mtm)),
            Item::Heading(title) => {
                let mi = NSMenuItem::initWithTitle_action_keyEquivalent(NSMenuItem::alloc(mtm), &NSString::from_str(title), None, &NSString::from_str(""));
                mi.setEnabled(false);
                menu.addItem(&mi);
            }
            Item::Action(title, _) => {
                let mi = NSMenuItem::initWithTitle_action_keyEquivalent(NSMenuItem::alloc(mtm), &NSString::from_str(title), Some(sel!(bitpullDockItem:)), &NSString::from_str(""));
                mi.setTarget(this.as_ref());
                mi.setTag(i as isize);
                menu.addItem(&mi);
            }
        }
    }
    *SHOWN.lock().unwrap() = items;
    Retained::autorelease_return(menu) as *mut AnyObject
}

unsafe extern "C-unwind" fn dock_item(_this: *mut AnyObject, _cmd: Sel, sender: *mut AnyObject) {
    if sender.is_null() {
        return;
    }
    let tag: isize = msg_send![sender, tag];
    let action = match SHOWN.lock().unwrap().get(tag as usize) {
        Some(Item::Action(_, a)) => a.clone(),
        _ => return,
    };
    if let Some(run) = RUN.get() {
        run(action);
    }
}

/// Adds the Dock menu. Call it on the main thread once the app has started (Tauri's setup).
pub fn install(build: Build, run: Run) {
    let Some(mtm) = MainThreadMarker::new() else { return };
    if BUILD.set(build).is_err() || RUN.set(run).is_err() {
        return;
    }
    let app = NSApplication::sharedApplication(mtm);
    unsafe {
        let delegate: *mut AnyObject = msg_send![&*app, delegate];
        if delegate.is_null() {
            return;
        }
        let class = ffi::object_getClass(delegate) as *mut AnyClass;
        let menu_imp: Imp = std::mem::transmute(dock_menu as unsafe extern "C-unwind" fn(*mut AnyObject, Sel, *mut AnyObject) -> *mut AnyObject);
        let item_imp: Imp = std::mem::transmute(dock_item as unsafe extern "C-unwind" fn(*mut AnyObject, Sel, *mut AnyObject));
        ffi::class_addMethod(class, sel!(applicationDockMenu:), menu_imp, c"@@:@".as_ptr());
        ffi::class_addMethod(class, sel!(bitpullDockItem:), item_imp, c"v@:@".as_ptr());
    }
}
