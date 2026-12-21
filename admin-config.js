/* NODE & CO · 오늘의 못산템 핫딜 — 관리자 설정 상수
   이 파일의 PIN 하나만 바꾸면 관리자 잠금 번호가 바뀝니다.
   (진짜 인증이 아니라 실수로 들어오는 걸 막는 가벼운 잠금입니다.) */
window.ADMIN_CONFIG = {
  PASS_HASH: "dcadfbcbd13de66d787316f23465628a263ab9dbf1189a10216dac1fc923dfe5",

  OWNER: "qordnsehd",
  REPO: "today-hotdeal",
  BRANCH: "main",
  DATA_PATH: "deals.json",
  IMAGES_DIR: "images",
  PUBLIC_URL: "https://qordnsehd.github.io/today-hotdeal/",

  IMAGE_SIZE: 900,        // 사진을 줄일 정사각형 한 변(px)
  IMAGE_QUALITY: 0.82,    // JPEG 품질(0~1)
  FRESH_DAYS: 7,          // 가격 확인 신선도 주의 기준(일)
  STALE_DAYS: 30,         // 가격 확인 신선도 경고 기준(일)
  OFF_TOLERANCE: 3        // 할인율 계산과 적힌 값의 허용 차이(%p)
};
