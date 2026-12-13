/*
 * AI 비서실 — 비밀이 아닌 설정만 이 파일에 둡니다.
 * 공용 키(RELAY_SHARED_KEY)·세션 시크릿은 절대 여기에 넣지 마세요. 서버 환경변수 전용입니다.
 *
 * GOOGLE_CLIENT_ID : Google Cloud Console > 사용자 인증 정보 > OAuth 클라이언트 ID(웹 애플리케이션)
 *                    승인된 JavaScript 원본에 https://jaehyupp-create.github.io 를 추가해야 로그인 버튼이 동작합니다.
 * RELAY_API_BASE   : ai-office-relay 를 배포한 Render 주소(끝에 / 없이).
 */
window.APP_CONFIG = {
  GOOGLE_CLIENT_ID: "23701606177-m3m8en8inhv6kugvhlskqblqc55qirmn.apps.googleusercontent.com",
  RELAY_API_BASE: "https://ai-office-relay-l8mb.onrender.com"
};
