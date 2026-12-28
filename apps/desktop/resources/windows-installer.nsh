; electron-builder's NSIS script includes this file (build-desktop-artifact.ts).

; Uninstalling takes Ryco's own rules out of Windows Firewall, if there are any. That needs an
; administrator, so Windows asks once; a "no" leaves the rules and still uninstalls. Never during an
; update or a silent run: both start the old uninstaller with /S.
!macro customUnInstall
  ${GetParameters} $R0
  ClearErrors
  ${GetOptions} $R0 "/S" $R1
  ${If} ${Errors}
  ${AndIfNot} ${isUpdated}
  ${AndIf} ${FileExists} "$INSTDIR\resources\ryco-windows-firewall.exe"
    nsExec::Exec '"$INSTDIR\resources\ryco-windows-firewall.exe" remove "${APP_EXECUTABLE_FILENAME}"'
    Pop $R0
  ${EndIf}
!macroend
