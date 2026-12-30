Unicode True
RequestExecutionLevel user
ManifestDPIAware true
SetCompressor zlib
!include MUI2.nsh
!include LogicLib.nsh
!include FileFunc.nsh
!include WordFunc.nsh
!include x64.nsh
!include Sections.nsh
!include "${Manifest}"
!ifdef FinalizeNode
  !uninstfinalize '"${FinalizeNode}" "scripts\windows\finish-uninstall.mjs" ${FinalizeMode} "%1"' = 0
!endif

!ifdef TestRoot
  !define Key "Software\DBSail.SetupTests.${TestId}"
  !define Links "${TestRoot}\links"
  !define DesktopLink "${TestRoot}\desktop"
  InstallDir "${TestRoot}\安装 DBSail"
!else
  !define Key "Software\Microsoft\Windows\CurrentVersion\Uninstall\com.dbsail.workbench"
  !define Links "$SMPROGRAMS"
  !define DesktopLink "$DESKTOP"
  InstallDir "$LOCALAPPDATA\Programs\DBSail"
!endif
!define Uninstaller "Uninstall DBSail.exe"
!define MUI_ICON "${SetupIcon}"
!define MUI_UNICON "${SetupIcon}"
Name "DBSail ${AppVersion}"
OutFile "${Output}"
BrandingText "DBSail"
VIProductVersion "${AppVersion}.0"
VIAddVersionKey "ProductName" "DBSail"
VIAddVersionKey "CompanyName" "DBSail"
VIAddVersionKey "FileDescription" "DBSail Setup"
VIAddVersionKey "LegalCopyright" "DBSail"
VIAddVersionKey "FileVersion" "${AppVersion}"
VIAddVersionKey "ProductVersion" "${AppVersion}"
ShowInstDetails nevershow
ShowUninstDetails nevershow
Var Previous
Var Stage
Var RollbackFailed
Var SetupMutex

!define MUI_ABORTWARNING
!define MUI_WELCOMEPAGE_TEXT "$(Welcome)"
!insertmacro MUI_PAGE_WELCOME
!define MUI_PAGE_CUSTOMFUNCTION_PRE DirectoryPre
!define MUI_PAGE_CUSTOMFUNCTION_LEAVE CheckDirectory
!insertmacro MUI_PAGE_DIRECTORY
!define MUI_COMPONENTSPAGE_NODESC
!insertmacro MUI_PAGE_COMPONENTS
!insertmacro MUI_PAGE_INSTFILES
!define MUI_FINISHPAGE_RUN "$INSTDIR\DBSail.exe"
!define MUI_FINISHPAGE_RUN_NOTCHECKED
!insertmacro MUI_PAGE_FINISH
!define MUI_UNCONFIRMPAGE_TEXT_TOP "$(KeepData)"
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_UNPAGE_FINISH
!insertmacro MUI_LANGUAGE "English"
!insertmacro MUI_LANGUAGE "SimpChinese"
!insertmacro MUI_RESERVEFILE_LANGDLL

LangString Welcome ${LANG_SIMPCHINESE} "将为当前用户安装 DBSail ${AppVersion}。$\r$\n$\r$\n检测到已安装的版本时，会在原目录更新。连接、脚本、历史和本地数据库都会保留。$\r$\n$\r$\n从便携版升级时可选择原程序目录。请先保存更改、结束事务并退出 DBSail。"
LangString Welcome ${LANG_ENGLISH} "Install DBSail ${AppVersion} for this user. Previous installations will be updated in place. Connections, scripts, history and local databases are preserved.$\r$\n$\r$\nTo upgrade a portable copy, choose its application folder. Save changes, finish transactions and exit DBSail before continuing."
LangString Core ${LANG_SIMPCHINESE} "DBSail 主程序及开始菜单快捷方式"
LangString Core ${LANG_ENGLISH} "DBSail application and Start menu shortcut"
LangString Shortcut ${LANG_SIMPCHINESE} "创建桌面快捷方式"
LangString Shortcut ${LANG_ENGLISH} "Create a desktop shortcut"
LangString InUse ${LANG_SIMPCHINESE} "DBSail 正在运行或程序文件正被使用。请保存工作、结束事务并退出程序，再重试。"
LangString InUse ${LANG_ENGLISH} "DBSail is running or its files are in use. Save your work, finish transactions and exit the application, then try again."
LangString Unsupported ${LANG_SIMPCHINESE} "需要 64 位 Windows。"
LangString Unsupported ${LANG_ENGLISH} "64-bit Windows is required."
LangString DirectoryError ${LANG_SIMPCHINESE} "请选择空目录或原 DBSail 程序目录。请勿选择磁盘根目录、链接或其他软件的目录。"
LangString DirectoryError ${LANG_ENGLISH} "Choose an empty folder or the original DBSail application folder. Drive roots, links and other applications are not supported."
LangString Older ${LANG_SIMPCHINESE} "已安装的 DBSail 版本更新。为保护工作区，已停止降级安装。"
LangString Older ${LANG_ENGLISH} "A newer DBSail version is installed. Downgrade has been stopped to protect your workspace."
LangString CopyFailed ${LANG_SIMPCHINESE} "安装未完成。请检查剩余空间和目录写入权限后重试。"
LangString CopyFailed ${LANG_ENGLISH} "Installation did not finish. Check free disk space and folder permissions, then try again."
LangString RestoreFailed ${LANG_SIMPCHINESE} "部分旧文件无法还原。备份保留在 $Stage\old 。请关闭占用程序后检查此目录。"
LangString RestoreFailed ${LANG_ENGLISH} "Some files could not be restored. Backups remain in $Stage\old. Close any programs using these files and check that folder."
LangString KeepData ${LANG_SIMPCHINESE} "卸载 DBSail 将移除程序和快捷方式。连接配置、查询历史、脚本、用户偏好和数据库文件将保留。"
LangString KeepData ${LANG_ENGLISH} "Remove the application and shortcuts. Connection settings, query history, scripts, preferences and databases will be kept."

!macro Fail Text
  !ifdef TestRoot
    WriteINIStr "${TestRoot}\setup-test.ini" "Diagnostics" "At" "$INSTDIR|$0|$1|$8|$Previous"
    WriteINIStr "${TestRoot}\setup-test.ini" "Diagnostics" "Error" "${Text}"
  !endif
  MessageBox MB_ICONSTOP|MB_OK "${Text}" /SD IDOK
  SetErrorLevel 2
  Abort
!macroend
!macro CheckPath Path
  System::Call 'kernel32::GetFileAttributesW(w "${Path}") i .r8'
  ${If} $8 != -1
    IntOp $8 $8 & 0x400
    ${If} $8 != 0
      !insertmacro Fail "$(DirectoryError)"
    ${EndIf}
  ${EndIf}
!macroend
!macro CheckFolder Item
  !insertmacro CheckPath "$INSTDIR\${Item}"
!macroend
!macro Start
  SetShellVarContext current
  ${IfNot} ${RunningX64}
    !insertmacro Fail "$(Unsupported)"
  ${EndIf}
  SetRegView 64
  System::Call 'kernel32::CreateMutexW(p 0, i 0, w "Local\DBSail.Setup") p .r0 ?e'
  Pop $1
  StrCpy $SetupMutex $0
  ${If} $1 = 183
  ${OrIf} $SetupMutex = 0
    !insertmacro Fail "$(InUse)"
  ${EndIf}
  ReadRegStr $Previous HKCU "${Key}" "InstallLocation"
!macroend
!macro CheckApp
  System::Call 'version::GetFileVersionInfoSizeW(w "$INSTDIR\DBSail.exe", p 0) i .r2'
  ${If} $2 = 0
    !insertmacro Fail "$(DirectoryError)"
  ${EndIf}
  System::Alloc $2
  Pop $3
  StrCpy $6 ""
  System::Call 'version::GetFileVersionInfoW(w "$INSTDIR\DBSail.exe", i 0, i r2, p r3) i .r4'
  ${If} $4 != 0
    System::Call 'version::VerQueryValueW(p r3, w "\StringFileInfo\040904b0\ProductName", *p .r5, *i .r4) i .r2'
    ${If} $2 != 0
      System::Call '*$5(&w32 .r6)'
    ${EndIf}
  ${EndIf}
  System::Free $3
  ${If} $6 != "DBSail"
    !insertmacro Fail "$(DirectoryError)"
  ${EndIf}
!macroend
!macro Unlocked
  ${If} ${FileExists} "$INSTDIR\DBSail.exe"
    !insertmacro CheckApp
    StrCpy $2 0
    ${Do}
      System::Call 'kernel32::CreateFileW(w "$INSTDIR\DBSail.exe", i 0x40000000, i 1, p 0, i 3, i 0, p 0) p .r0'
      ${If} $0 != -1
        System::Call 'kernel32::CloseHandle(p r0)'
        ${ExitDo}
      ${EndIf}
      IntOp $2 $2 + 1
      ${If} $2 >= 16
        !insertmacro Fail "$(InUse)"
      ${EndIf}
      Sleep 150
    ${Loop}
  ${EndIf}
!macroend

Function DirectoryPre
  ${If} $Previous != ""
    Abort
  ${EndIf}
FunctionEnd

Function CheckDirectory
  GetFullPathName $9 "$INSTDIR"
  ${If} $9 != ""
    StrCpy $INSTDIR $9
  ${EndIf}
  ${GetRoot} "$INSTDIR" $0
  StrLen $1 $INSTDIR
  ${If} $INSTDIR == ""
  ${OrIf} $INSTDIR == $0
  ${OrIf} $INSTDIR == "$0\"
  ${OrIf} $1 > 125
    !insertmacro Fail "$(DirectoryError)"
  ${EndIf}
  !insertmacro CheckPath "$INSTDIR"
  !insertmacro ForDirs CheckFolder
  ${If} ${FileExists} "$INSTDIR\DBSail.exe"
    ; Only portable copies require the full set of identifying files.
    ; Registered installations can be repaired after losing app.asar.
    ${If} $Previous != $INSTDIR
      ${IfNot} ${FileExists} "$INSTDIR\resources\app.asar"
      ${OrIfNot} ${FileExists} "$INSTDIR\LICENSES.chromium.html"
        !insertmacro Fail "$(DirectoryError)"
      ${EndIf}
    ${EndIf}
    ${GetFileVersion} "$INSTDIR\DBSail.exe" $0
    ${If} $0 == ""
      !insertmacro Fail "$(DirectoryError)"
    ${EndIf}
    ${VersionCompare} "$0" "${AppVersion}.0" $1
    ${If} $1 == 1
      !insertmacro Fail "$(Older)"
    ${EndIf}
    !insertmacro Unlocked
  ${ElseIf} $Previous != $INSTDIR
    FindFirst $0 $1 "$INSTDIR\*"
    ${DoWhile} $1 != ""
      ${If} $1 != "."
      ${AndIf} $1 != ".."
        FindClose $0
        !insertmacro Fail "$(DirectoryError)"
      ${EndIf}
      FindNext $0 $1
    ${Loop}
    FindClose $0
  ${EndIf}
FunctionEnd

!macro PrepareDir Item
  CreateDirectory "$Stage\old\${Item}"
  CreateDirectory "$INSTDIR\${Item}"
!macroend
!macro CheckStaged Item
  IfFileExists "$Stage\new\${Item}" +2
  Goto cleanup
!macroend
!macro ReplaceFile Item
  ${If} ${FileExists} "$INSTDIR\${Item}"
    Rename "$INSTDIR\${Item}" "$Stage\old\${Item}"
    IfErrors rollback
  ${EndIf}
  Rename "$Stage\new\${Item}" "$INSTDIR\${Item}"
  IfErrors rollback
!macroend
!macro RestoreFile Item
  ClearErrors
  ${IfNot} ${FileExists} "$Stage\new\${Item}"
    Rename "$INSTDIR\${Item}" "$Stage\new\${Item}"
  ${EndIf}
  ${If} ${FileExists} "$Stage\old\${Item}"
    Rename "$Stage\old\${Item}" "$INSTDIR\${Item}"
  ${EndIf}
  ${If} ${Errors}
    StrCpy $RollbackFailed 1
  ${EndIf}
!macroend
!macro CleanFile Item
  Delete "$Stage\new\${Item}"
  Delete "$Stage\old\${Item}"
!macroend
!macro CleanDir Item
  RMDir "$Stage\new\${Item}"
  RMDir "$Stage\old\${Item}"
!macroend
Function CleanStage
  SetOutPath "$TEMP"
  !insertmacro ForFiles CleanFile
  !insertmacro ForDirsReverse CleanDir
  RMDir "$Stage\new"
  RMDir "$Stage\old"
  RMDir "$Stage"
FunctionEnd

Section "$(Core)" Main
  SectionIn RO
  Call CheckDirectory
  ClearErrors
  CreateDirectory "$INSTDIR"
  IfErrors failed
  GetTempFileName $Stage "$INSTDIR"
  IfErrors failed
  Delete "$Stage"
  IfErrors failed
  CreateDirectory "$Stage"
  IfErrors failed
  SetOutPath "$Stage\new"
  IfErrors cleanup
  SetOverwrite on
  File /r "${AppSource}\*"
  IfErrors cleanup
  WriteUninstaller "$Stage\new\${Uninstaller}"
  IfErrors cleanup
  CreateDirectory "$Stage\old"
  !insertmacro ForDirs PrepareDir
  IfErrors cleanup
  ClearErrors
  !insertmacro ForFiles CheckStaged
  !insertmacro ForFiles ReplaceFile
  WriteRegStr HKCU "${Key}" "DisplayName" "DBSail"
  WriteRegStr HKCU "${Key}" "DisplayVersion" "${AppVersion}"
  WriteRegStr HKCU "${Key}" "DisplayIcon" "$INSTDIR\DBSail.exe,0"
  WriteRegStr HKCU "${Key}" "Publisher" "DBSail"
  WriteRegStr HKCU "${Key}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "${Key}" "UninstallString" '"$INSTDIR\${Uninstaller}"'
  WriteRegStr HKCU "${Key}" "QuietUninstallString" '"$INSTDIR\${Uninstaller}" /S'
  WriteRegDWORD HKCU "${Key}" "NoModify" 1
  WriteRegDWORD HKCU "${Key}" "NoRepair" 1
  WriteRegDWORD HKCU "${Key}" "EstimatedSize" ${InstalledKB}
  WriteRegDWORD HKCU "${Key}" "Language" $LANGUAGE
  IfErrors rollback
  Call CleanStage
  SetOutPath "$INSTDIR"
  !ifdef TestRoot
    CreateDirectory "${Links}"
    CreateDirectory "${DesktopLink}"
  !endif
  ${IfNot} ${FileExists} "${Links}\DBSail.lnk"
    ClearErrors
    CreateShortcut "${Links}\DBSail.lnk" "$INSTDIR\DBSail.exe" "" "$INSTDIR\DBSail.exe" 0
    IfErrors +2
    WriteRegDWORD HKCU "${Key}" "StartShortcut" 1
  ${EndIf}
  ReadRegDWORD $0 HKCU "${Key}" "DesktopShortcut"
  ${If} $0 = 1
    Delete "${DesktopLink}\DBSail.lnk"
    WriteRegDWORD HKCU "${Key}" "DesktopShortcut" 0
  ${EndIf}
  Goto done

  rollback:
    !ifdef TestRoot
      WriteINIStr "${TestRoot}\setup-test.ini" "Diagnostics" "Rollback" "1"
    !endif
    StrCpy $RollbackFailed 0
    !insertmacro ForFiles RestoreFile
    ${If} $RollbackFailed == 1
      !insertmacro Fail "$(RestoreFailed)"
    ${EndIf}
  cleanup:
    Call CleanStage
  failed:
    !insertmacro Fail "$(CopyFailed)"
  done:
SectionEnd

Section "$(Shortcut)" Desktop
  SetOutPath "$INSTDIR"
  ${IfNot} ${FileExists} "${DesktopLink}\DBSail.lnk"
    ClearErrors
    CreateShortcut "${DesktopLink}\DBSail.lnk" "$INSTDIR\DBSail.exe" "" "$INSTDIR\DBSail.exe" 0
    IfErrors +2
    WriteRegDWORD HKCU "${Key}" "DesktopShortcut" 1
  ${EndIf}
SectionEnd

Function .onInit
  !ifdef TestRoot
    StrCpy $INSTDIR "${TestRoot}\安装 DBSail"
  !endif
  ${IfNot} ${Silent}
    !insertmacro MUI_LANGDLL_DISPLAY
  ${EndIf}
  !insertmacro Start
  ${If} $Previous != ""
    StrCpy $INSTDIR $Previous
    ReadRegStr $0 HKCU "${Key}" "DisplayVersion"
    ${VersionCompare} "$0" "${AppVersion}" $1
    ${If} $1 == 1
      !insertmacro Fail "$(Older)"
    ${EndIf}
    ${IfNot} ${FileExists} "${DesktopLink}\DBSail.lnk"
      !insertmacro UnselectSection ${Desktop}
    ${EndIf}
  ${EndIf}
FunctionEnd

!macro Preflight Item
  ${If} ${FileExists} "$INSTDIR\${Item}"
    System::Call 'kernel32::CreateFileW(w "$INSTDIR\${Item}", i 0x10000, i 7, p 0, i 3, i 0, p 0) p .r0'
    ${If} $0 = -1
      !ifdef TestRoot
        WriteINIStr "${TestRoot}\setup-test.ini" "Diagnostics" "Preflight" "1"
      !endif
      !insertmacro Fail "$(InUse)"
    ${EndIf}
    System::Call 'kernel32::CloseHandle(p r0)'
  ${EndIf}
!macroend
!macro RemoveItem Item
  !if "${Item}" != "${Uninstaller}"
    Delete "$INSTDIR\${Item}"
  !endif
!macroend
!macro RemoveDir Item
  RMDir "$INSTDIR\${Item}"
!macroend
Function un.onInit
  !insertmacro Start
  ReadRegDWORD $0 HKCU "${Key}" "Language"
  ${If} $0 != ""
    StrCpy $LANGUAGE $0
  ${EndIf}
  ${If} $Previous != $INSTDIR
    !insertmacro Fail "$(DirectoryError)"
  ${EndIf}
FunctionEnd

Section "Uninstall"
  !insertmacro CheckPath "$INSTDIR"
  !insertmacro ForDirs CheckFolder
  !insertmacro Unlocked
  SetOutPath "$TEMP"
  ClearErrors
  !insertmacro ForFiles Preflight
  ClearErrors
  !insertmacro ForFiles RemoveItem
  ${If} ${Errors}
    !insertmacro Fail "$(InUse)"
  ${EndIf}
  !insertmacro ForDirsReverse RemoveDir
  ReadRegDWORD $0 HKCU "${Key}" "StartShortcut"
  ${If} $0 = 1
    Delete "${Links}\DBSail.lnk"
  ${EndIf}
  ReadRegDWORD $0 HKCU "${Key}" "DesktopShortcut"
  ${If} $0 = 1
    Delete "${DesktopLink}\DBSail.lnk"
  ${EndIf}
  Delete "$INSTDIR\${Uninstaller}"
  DeleteRegKey HKCU "${Key}"
  RMDir "$INSTDIR"
SectionEnd
