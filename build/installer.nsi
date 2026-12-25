; Windows setup file for Hospital Ops Desk. Build with: npm run build (needs NSIS 3).
Unicode true
!include MUI2.nsh
!include LogicLib.nsh
!include FileFunc.nsh
!include x64.nsh
; makensis starts in this folder.
!cd ".."
!define NAME "Hospital Ops Desk"
!define VERSION "1.1.0"
!define EXE "Hospital Ops Desk.exe"
!define UKEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\HospitalOpsDesk"
!define FROM "dist/win-unpacked"
Name "${NAME}"
OutFile "dist/Hospital Ops Desk Setup ${VERSION}.exe"
RequestExecutionLevel user
SetCompressor /SOLID lzma
ManifestDPIAware true
VIProductVersion "${VERSION}.0"
VIAddVersionKey ProductName "${NAME}"
VIAddVersionKey FileDescription "${NAME} setup"
VIAddVersionKey FileVersion "${VERSION}"
VIAddVersionKey LegalCopyright ""
!define MUI_ICON "build/icon.ico"
!define MUI_UNICON "build/icon.ico"
!define MUI_WELCOMEPAGE_TEXT "This will install Hospital Ops Desk on this computer.$\r$\n$\r$\nIt works without internet. If the app is open, close it first.$\r$\n$\r$\nClick Next to continue."
!define MUI_DIRECTORYPAGE_TEXT_TOP "Choose where to install the app. If this computer has a drive D, it is already chosen. Records are kept in a separate folder."
!define MUI_FINISHPAGE_RUN "$INSTDIR\${EXE}"
!define MUI_FINISHPAGE_RUN_TEXT "Open Hospital Ops Desk"
!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "English"

Function .onInit
  ${IfNot} ${RunningX64}
    MessageBox MB_ICONSTOP "This app needs 64-bit Windows 10 or newer." /SD IDOK
    Abort
  ${EndIf}
  ; An update goes to the folder used before. A first install suggests a fixed drive D.
  ReadRegStr $0 HKCU "${UKEY}" "InstallLocation"
  ${If} $INSTDIR != ""
  ${ElseIf} $0 != ""
    StrCpy $INSTDIR $0
  ${Else}
    StrCpy $INSTDIR "$LOCALAPPDATA\Programs\${NAME}"
    System::Call 'kernel32::GetDriveType(t "D:\") i .r1'
    ${If} $1 == 3
      StrCpy $INSTDIR "D:\Apps\${NAME}"
    ${EndIf}
  ${EndIf}
FunctionEnd

!macro CLOSED
  ${Do}
    ClearErrors
    ${IfNot} ${FileExists} "$INSTDIR\${EXE}"
      ${Break}
    ${EndIf}
    FileOpen $2 "$INSTDIR\${EXE}" a
    ${IfNot} ${Errors}
      FileClose $2
      ${Break}
    ${EndIf}
    MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "Hospital Ops Desk is still open.$\r$\n$\r$\nIn the app, choose App, then Stop and close. Then click Retry." /SD IDCANCEL IDRETRY +2
    Abort
  ${Loop}
  ClearErrors
!macroend

Section
  !insertmacro CLOSED
  SetOutPath "$INSTDIR"
  File /r "${FROM}/*.*"
  WriteUninstaller "$INSTDIR\Uninstall.exe"
  CreateShortcut "$DESKTOP\${NAME}.lnk" "$INSTDIR\${EXE}"
  CreateShortcut "$SMPROGRAMS\${NAME}.lnk" "$INSTDIR\${EXE}"
  WriteRegStr HKCU "${UKEY}" "DisplayName" "${NAME}"
  WriteRegStr HKCU "${UKEY}" "DisplayVersion" "${VERSION}"
  WriteRegStr HKCU "${UKEY}" "Publisher" "${NAME}"
  WriteRegStr HKCU "${UKEY}" "DisplayIcon" "$INSTDIR\${EXE}"
  WriteRegStr HKCU "${UKEY}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "${UKEY}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
  WriteRegDWORD HKCU "${UKEY}" "NoModify" 1
  WriteRegDWORD HKCU "${UKEY}" "NoRepair" 1
  ${GetSize} "$INSTDIR" "/S=0K" $0 $1 $2
  IntFmt $0 "0x%08X" $0
  WriteRegDWORD HKCU "${UKEY}" "EstimatedSize" "$0"
SectionEnd

; Removes only the files this setup installed. Records are never deleted.
Section "Uninstall"
  !insertmacro CLOSED
  !include "dist/uninstall-files.nsh"
  Delete "$INSTDIR\Uninstall.exe"
  RMDir "$INSTDIR"
  Delete "$DESKTOP\${NAME}.lnk"
  Delete "$SMPROGRAMS\${NAME}.lnk"
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "HospitalOpsDesk"
  DeleteRegKey HKCU "${UKEY}"
  MessageBox MB_OK "The app was removed. Your records were kept.$\r$\n$\r$\nLook in: D:\Hospital Ops Desk Data$\r$\nor, without a drive D: $APPDATA\Hospital Ops Desk Data" /SD IDOK
SectionEnd
