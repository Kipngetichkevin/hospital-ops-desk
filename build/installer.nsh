; First install: suggest drive D when this computer has one. Updates keep the earlier folder.
!macro customInit
  ReadRegStr $0 HKCU "${INSTALL_REGISTRY_KEY}" InstallLocation
  ${If} $0 == ""
  ${AndIf} ${FileExists} "D:\*.*"
    StrCpy $INSTDIR "D:\Apps\${APP_FILENAME}"
  ${EndIf}
!macroend
