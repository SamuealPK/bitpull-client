; BitPull: hooks of the Windows (NSIS) installer.
; The background agent (bitpull-agent.exe) keeps running after the window is closed, so installing,
; updating or uninstalling would fail with "Error opening file for writing". Stop it first; the app
; starts it again after installation.

!macro BITPULL_STOP_AGENT
  nsExec::Exec 'taskkill /F /T /IM bitpull-agent.exe'
  Pop $0
  nsExec::Exec 'taskkill /F /T /IM bitpull-desktop.exe'
  Pop $0
  ; Give Windows a moment to release the files.
  Sleep 1500
!macroend

!macro NSIS_HOOK_PREINSTALL
  !insertmacro BITPULL_STOP_AGENT
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  !insertmacro BITPULL_STOP_AGENT
  ; Start at login: remove the entry the app created, so Windows does not try to start a removed app.
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "BitPull"
!macroend
