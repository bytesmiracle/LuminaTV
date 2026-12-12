; 光影 · LuminaTV — Windows 标准安装程序 (NSIS 3.x Unicode)
; 支持：免管理员权限安装、覆盖升级自动保留 .env 与 LuminaTV.ini、/S 静默自更新后自动重启、干净卸载

Unicode True
SetCompressor /SOLID lzma
SetCompressorDictSize 32

!include "MUI2.nsh"
!include "LogicLib.nsh"

!ifndef APP_VERSION
  !define APP_VERSION "1.1.1"
!endif
!ifndef SRC_DIR
  !define SRC_DIR "..\..\..\dist\LuminaTV-Windows-x64"
!endif
!ifndef OUT_FILE
  !define OUT_FILE "..\..\..\dist\LuminaTV-Setup-Windows-x64.exe"
!endif
!ifndef ICON_FILE
  !define ICON_FILE "LuminaTV.ico"
!endif

!define APP_NAME "光影 · LuminaTV"
!define APP_EN_NAME "LuminaTV"
!define APP_PUBLISHER "bytesmiracle"
!define APP_URL "https://github.com/bytesmiracle/LuminaTV"
!define APP_EXE "LuminaTV.exe"
!define REG_APP_KEY "Software\LuminaTV"
!define REG_UNINST_KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\LuminaTV"
!define REG_RUN_KEY "Software\Microsoft\Windows\CurrentVersion\Run"

Name "${APP_NAME} ${APP_VERSION}"
OutFile "${OUT_FILE}"
InstallDir "$LOCALAPPDATA\Programs\${APP_EN_NAME}"
InstallDirRegKey HKCU "${REG_APP_KEY}" "InstallDir"
RequestExecutionLevel user
BrandingText "${APP_NAME} v${APP_VERSION}"

; 图标与 MUI2 界面配置
!define MUI_ICON "${ICON_FILE}"
!define MUI_UNICON "${ICON_FILE}"
!define MUI_ABORTWARNING
!define MUI_FINISHPAGE_RUN "$INSTDIR\${APP_EXE}"
!define MUI_FINISHPAGE_RUN_TEXT "立即启动 ${APP_NAME}"
!define MUI_FINISHPAGE_LINK "访问 GitHub 项目主页"
!define MUI_FINISHPAGE_LINK_LOCATION "${APP_URL}"

!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_COMPONENTS
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH

!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES

!insertmacro MUI_LANGUAGE "SimpChinese"

; 版本信息（右键属性可见）
VIProductVersion "${APP_VERSION}.0"
VIAddVersionKey /LANG=${LANG_SIMPCHINESE} "ProductName" "${APP_NAME}"
VIAddVersionKey /LANG=${LANG_SIMPCHINESE} "CompanyName" "${APP_PUBLISHER}"
VIAddVersionKey /LANG=${LANG_SIMPCHINESE} "FileDescription" "${APP_NAME} 安装程序"
VIAddVersionKey /LANG=${LANG_SIMPCHINESE} "FileVersion" "${APP_VERSION}"
VIAddVersionKey /LANG=${LANG_SIMPCHINESE} "ProductVersion" "${APP_VERSION}"
VIAddVersionKey /LANG=${LANG_SIMPCHINESE} "LegalCopyright" "AGPL-3.0"

; 核心安装组件（必选）
Section "主程序（必选）" SecCore
  SectionIn RO

  ; 1) 优雅关闭旧版进程，防止文件占用（不加 /T，避免静默自更新时误杀外部安装进程树）
  nsExec::ExecToStack 'taskkill /F /IM ${APP_EXE}'
  Pop $0
  Pop $1
  Sleep 700

  ; 2) 覆盖升级前备份用户配置（.env 密码/订阅 与 LuminaTV.ini 端口/局域网设置）
  Delete "$TEMP\lumina-upgrade-env.bak"
  Delete "$TEMP\lumina-upgrade-ini.bak"
  ${If} ${FileExists} "$INSTDIR\app\.env"
    CopyFiles /SILENT "$INSTDIR\app\.env" "$TEMP\lumina-upgrade-env.bak"
  ${EndIf}
  ${If} ${FileExists} "$INSTDIR\LuminaTV.ini"
    CopyFiles /SILENT "$INSTDIR\LuminaTV.ini" "$TEMP\lumina-upgrade-ini.bak"
  ${EndIf}

  ; 3) 清理旧 app 目录避免残留历史 chunk，再写入新版文件
  RMDir /r "$INSTDIR\app"
  SetOutPath "$INSTDIR"
  File "${SRC_DIR}\${APP_EXE}"
  File "${SRC_DIR}\LuminaTV.ini"
  File "${SRC_DIR}\README.txt"
  File "${ICON_FILE}"

  SetOutPath "$INSTDIR\runtime"
  File /r "${SRC_DIR}\runtime\*.*"

  SetOutPath "$INSTDIR\app"
  File /r "${SRC_DIR}\app\*.*"

  ; 4) 恢复用户原有配置文件
  ${If} ${FileExists} "$TEMP\lumina-upgrade-env.bak"
    CopyFiles /SILENT "$TEMP\lumina-upgrade-env.bak" "$INSTDIR\app\.env"
    Delete "$TEMP\lumina-upgrade-env.bak"
  ${EndIf}
  ${If} ${FileExists} "$TEMP\lumina-upgrade-ini.bak"
    CopyFiles /SILENT "$TEMP\lumina-upgrade-ini.bak" "$INSTDIR\LuminaTV.ini"
    Delete "$TEMP\lumina-upgrade-ini.bak"
  ${EndIf}

  ; 5) 生成卸载程序与注册表项
  SetOutPath "$INSTDIR"
  WriteUninstaller "$INSTDIR\Uninstall.exe"

  WriteRegStr HKCU "${REG_APP_KEY}" "InstallDir" "$INSTDIR"
  WriteRegStr HKCU "${REG_APP_KEY}" "Version" "${APP_VERSION}"

  WriteRegStr HKCU "${REG_UNINST_KEY}" "DisplayName" "${APP_NAME}"
  WriteRegStr HKCU "${REG_UNINST_KEY}" "DisplayVersion" "${APP_VERSION}"
  WriteRegStr HKCU "${REG_UNINST_KEY}" "Publisher" "${APP_PUBLISHER}"
  WriteRegStr HKCU "${REG_UNINST_KEY}" "URLInfoAbout" "${APP_URL}"
  WriteRegStr HKCU "${REG_UNINST_KEY}" "DisplayIcon" "$INSTDIR\LuminaTV.ico"
  WriteRegStr HKCU "${REG_UNINST_KEY}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "${REG_UNINST_KEY}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
  WriteRegDWORD HKCU "${REG_UNINST_KEY}" "NoModify" 1
  WriteRegDWORD HKCU "${REG_UNINST_KEY}" "NoRepair" 1

  ; 6) 创建开始菜单快捷方式
  CreateDirectory "$SMPROGRAMS\${APP_NAME}"
  CreateShortCut "$SMPROGRAMS\${APP_NAME}\${APP_NAME}.lnk" "$INSTDIR\${APP_EXE}" "" "$INSTDIR\LuminaTV.ico" 0
  CreateShortCut "$SMPROGRAMS\${APP_NAME}\卸载 ${APP_NAME}.lnk" "$INSTDIR\Uninstall.exe" "" "$INSTDIR\LuminaTV.ico" 0
SectionEnd

Section "创建桌面快捷方式" SecDesktop
  CreateShortCut "$DESKTOP\${APP_NAME}.lnk" "$INSTDIR\${APP_EXE}" "" "$INSTDIR\LuminaTV.ico" 0
SectionEnd

Section /o "开机自动启动（托盘静默常驻）" SecAutoStart
  WriteRegStr HKCU "${REG_RUN_KEY}" "${APP_EN_NAME}" '"$INSTDIR\${APP_EXE}"'
SectionEnd

; 静默升级（/S）完成后自动重启新版应用
Function .onInstSuccess
  IfSilent 0 +2
    Exec '"$INSTDIR\${APP_EXE}"'
FunctionEnd

; 卸载流程
Section "Uninstall"
  nsExec::ExecToStack 'taskkill /F /IM ${APP_EXE} /T'
  Pop $0
  Pop $1
  Sleep 500

  Delete "$DESKTOP\${APP_NAME}.lnk"
  RMDir /r "$SMPROGRAMS\${APP_NAME}"

  DeleteRegValue HKCU "${REG_RUN_KEY}" "${APP_EN_NAME}"
  DeleteRegKey HKCU "${REG_UNINST_KEY}"
  DeleteRegKey HKCU "${REG_APP_KEY}"

  RMDir /r "$INSTDIR\app"
  RMDir /r "$INSTDIR\runtime"
  RMDir /r "$INSTDIR\data"
  Delete "$INSTDIR\${APP_EXE}"
  Delete "$INSTDIR\LuminaTV.ini"
  Delete "$INSTDIR\README.txt"
  Delete "$INSTDIR\LuminaTV.ico"
  Delete "$INSTDIR\Uninstall.exe"
  RMDir "$INSTDIR"
SectionEnd
