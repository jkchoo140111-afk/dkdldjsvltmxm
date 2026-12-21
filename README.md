# 아이언 피스트 온라인

## Render에 올리기
1. https://github.com 에서 새 저장소(New repository)를 만든다. 예: iron-fist
2. "uploading an existing file"을 눌러 이 폴더의 파일을 전부 올리고 Commit 한다.
   (server.js, package.json, index.html, render.yaml, README.md)
3. https://render.com 에 가입한다. (GitHub 계정으로 로그인 가능)
4. 오른쪽 위 + New → Web Service → 방금 만든 저장소의 Connect
5. 아래처럼 입력하고 Deploy
   - Language: Node
   - Region: Singapore (있으면 선택, 한국에서 가장 가까움)
   - Build Command: npm install
   - Start Command: npm start
   - Compute / Instance Type: Free
6. 배포가 끝나면 나오는 https://....onrender.com 주소로 접속!

## 친구랑 하기
1. 둘 다 같은 onrender.com 주소로 접속 → 온라인 대전 → 닉네임 입력
2. 한 명이 방 제목을 쓰고 "방 만들기" → 방 코드 5글자를 친구에게 알려 준다
3. 친구가 코드를 입력하고 "참가하기" → 둘 다 파이터를 고르고 "준비!"

조작은 두 사람 모두 WASD + F G V B + Q 를 쓰면 된다 (화살표 + K L , . / 도 가능).

## 알아둘 것
- 무료 서버는 15분 동안 아무도 안 쓰면 잠든다. 다시 켜질 때 1분쯤 걸린다.
- 게임 계산은 방장 컴퓨터가 한다. 방장이 창을 최소화하거나 다른 탭으로 가면 게임이 멈춘다.
- 서버를 다시 배포하거나 재시작하면 열려 있던 방은 사라진다.

## 내 컴퓨터에서 시험하기 (Node.js 필요)
    npm install
    npm start
브라우저 창 두 개로 http://localhost:3000 접속.
