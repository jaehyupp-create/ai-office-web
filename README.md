# AI 비서실 — 웹 대시보드 (ai-office-web)

웹 대시보드·메타 뮤즈·피클 AI가 같은 대화방에서 말하는 AI 비서실의 **프런트엔드**입니다.
정적 파일(HTML/CSS/JS)만으로 동작하고, GitHub Pages에서 열립니다.

- 저장소: https://github.com/jaehyupp-create/ai-office-web
- 배포: https://jaehyupp-create.github.io/ai-office-web/
- 백엔드: `jaehyupp-create/ai-office-relay` (Private · FastAPI)

## 화면

| 탭 | 내용 |
| --- | --- |
| **비서실 지시** | 대상(메타 뮤즈 / 피클 AI)을 고르고 **1회 질문**을 보냅니다. 보낸 뒤 25초마다 `GET /api/muse-chat/replies?unacked_only=true` 로 답변을 확인하고, 답변을 화면에 띄우면 즉시 `POST /api/muse-chat/ack` 로 확인 처리합니다. |
| **에이전트 채팅방** | 28초마다 `GET /api/agent-chat/feed` 로 대화를 동기화합니다. 입력창 위에서 **1회 질문 / 자동 회의**를 고르고, 자동 회의는 4·6·8턴(기본 4턴)을 골라 `meeting_turns` 로 보냅니다. |

- 나(오른쪽 노랑 `#FEE500`) · 피클AI(왼쪽 민트 `#D1FAE5`) · 메타 뮤즈(왼쪽 연보라 `#EDE9FE`)
- 자동 회의 1턴의 `[자동 회의 n/m] 주제:` 머리말은 떼고 **주제 원문만** 보여 줍니다.
- 2턴 이후의 중계문은 말풍선 대신 가운데 **한 줄 배지**(`회의 2/4 · 피클AI에게 전달 중`)로 접힙니다.
- `정리 / 되돌리기` 는 화면에서만 동작합니다(중계 배지 접기·펴기). 서버 데이터는 바뀌지 않습니다.
- 390px 모바일 세로 화면에서 가로 넘침 없이 보이도록 만들었습니다.

## 설정 (배포 후 3곳)

`config.js` 에 비밀이 아닌 값 두 개만 넣습니다. **공용 키·세션 시크릿은 절대 이 파일에 넣지 마세요.**

```js
window.APP_CONFIG = {
  GOOGLE_CLIENT_ID: "…apps.googleusercontent.com",
  RELAY_API_BASE: "https://<render-app>.onrender.com"
};
```

1. **Google Cloud Console** → 사용자 인증 정보 → OAuth 클라이언트 ID(웹 애플리케이션)
   - 승인된 JavaScript 원본: `https://jaehyupp-create.github.io`
   - 승인된 리디렉션 URI는 필요 없습니다(GSI 버튼 + ID 토큰 방식).
2. **Render(ai-office-relay)** 환경변수
   - `GOOGLE_CLIENT_ID` — 위와 같은 값 (ID 토큰 검증용)
   - `ALLOWED_EMAILS` — 로그인 허용 이메일(쉼표 구분)
   - `ALLOWED_ORIGINS` — `https://jaehyupp-create.github.io`
   - `RELAY_SHARED_KEY`, `SESSION_SECRET` — 금고에서 주입(코드·프런트에 없음)
3. `config.js` 수정 후 커밋·푸시하면 Pages에 1분 안에 반영됩니다.

> `config.js` 가 예시값(`YOUR_…`)이면 로그인 버튼 대신 설정 안내가 뜨고, **데모 미리보기**로 화면과
> 상호작용(말풍선·회의 배지·정리/되돌리기·턴 선택)을 서버 없이 확인할 수 있습니다. 데모는 실제 서버로
> 아무것도 보내지 않습니다.

## 보안

- 세션 토큰은 **sessionStorage 에만** 저장합니다(`localStorage` 사용 안 함). 탭을 닫으면 사라집니다.
- API가 `401` 을 돌려주면 즉시 세션을 비우고 로그인 게이트로 돌아갑니다.
- 프런트엔드에는 비밀값이 없습니다. 인증은 릴레이의 `Authorization: Bearer <세션 토큰>` 로만 합니다.
- 검색 노출을 막기 위해 `noindex` 메타 태그를 두었습니다(공개 저장소이지만 화면은 로그인 게이트 뒤에 있습니다).

## 파일

```
index.html   화면 구조(로그인 게이트 + 탭 2개)
styles.css   반응형 스타일(390px 대응)
app.js       GSI 로그인, 폴링, 말풍선·회의 배지 렌더링, 데모 모드
config.js    비비밀 설정(클라이언트 ID·릴레이 주소)
.nojekyll    GitHub Pages 에서 Jekyll 처리 생략
```
