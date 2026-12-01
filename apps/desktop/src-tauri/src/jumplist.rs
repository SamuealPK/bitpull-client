//! Windows: the menu of BitPull's taskbar button (right click), its "Jump List": new window, new chat,
//! Projects and the latest agents. Each item starts BitPull with `--bitpull-open=...`; the app already
//! running gets it (single instance) and opens what was asked.

use windows::core::{Interface, HSTRING};
use windows::Win32::Storage::EnhancedStorage::PKEY_Title;
use windows::Win32::System::Com::StructuredStorage::PROPVARIANT;
use windows::Win32::System::Com::{CoCreateInstance, CoInitializeEx, CLSCTX_INPROC_SERVER, COINIT_APARTMENTTHREADED};
use windows::Win32::UI::Shell::Common::{IObjectArray, IObjectCollection};
use windows::Win32::UI::Shell::PropertiesSystem::IPropertyStore;
use windows::Win32::UI::Shell::{DestinationList, EnumerableObjectCollection, ICustomDestinationList, IShellLinkW, ShellLink};

fn links(items: &[(String, String)]) -> windows::core::Result<IObjectArray> {
    let exe = std::env::current_exe().unwrap_or_default();
    let exe = HSTRING::from(exe.to_string_lossy().as_ref());
    unsafe {
        let all: IObjectCollection = CoCreateInstance(&EnumerableObjectCollection, None, CLSCTX_INPROC_SERVER)?;
        for (title, arg) in items {
            let link: IShellLinkW = CoCreateInstance(&ShellLink, None, CLSCTX_INPROC_SERVER)?;
            link.SetPath(&exe)?;
            link.SetArguments(&HSTRING::from(arg.as_str()))?;
            link.SetIconLocation(&exe, 0)?;
            link.SetDescription(&HSTRING::from(title.as_str()))?;
            let store: IPropertyStore = link.cast()?;
            store.SetValue(&PKEY_Title, &PROPVARIANT::from(title.as_str()))?;
            store.Commit()?;
            all.AddObject(&link)?;
        }
        all.cast()
    }
}

/// Writes the list: `tasks` always there, `recent` under its own heading (left out when empty).
pub fn set(tasks: &[(String, String)], recent_title: &str, recent: &[(String, String)]) -> windows::core::Result<()> {
    unsafe {
        let _ = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
        let list: ICustomDestinationList = CoCreateInstance(&DestinationList, None, CLSCTX_INPROC_SERVER)?;
        let mut slots = 0u32;
        let _removed: IObjectArray = list.BeginList(&mut slots)?;
        if !recent.is_empty() {
            list.AppendCategory(&HSTRING::from(recent_title), &links(recent)?)?;
        }
        list.AddUserTasks(&links(tasks)?)?;
        list.CommitList()?;
    }
    Ok(())
}
