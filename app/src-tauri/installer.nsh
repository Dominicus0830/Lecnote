; 설치·제거 전에 남아 있는 처리 프로그램(daemon·MCP 서버)을 끈다. 앱 창을 닫아도 daemon은 따로 살아 있어서 파일을 덮어쓰지 못한다
!macro NSIS_HOOK_PREINSTALL
  nsExec::Exec 'taskkill /F /IM lecnote-daemon.exe'
  nsExec::Exec 'taskkill /F /IM lecnote-mcp.exe'
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  nsExec::Exec 'taskkill /F /IM lecnote-daemon.exe'
  nsExec::Exec 'taskkill /F /IM lecnote-mcp.exe'
!macroend
