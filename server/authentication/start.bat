@echo off
chcp 65001 >nul
cd /d %~dp0
echo 启动身份认证服务：0.0.0.0:5004（局域网可访问，真机预览请把小程序服务地址改成本机局域网 IP）
python app.py --host 0.0.0.0 --port 5004
pause
