# 학습기록(progress) 스키마

`app.js` 의 `normalizeProgress()` 가 이 문서의 단일 구현체다. 스키마를 바꿀 때는
**이 문서 → `SCHEMA_VERSION` 상향 → `normalizeProgress()` 마이그레이션** 순서로 고친다.

## 저장 위치

| | |
|---|---|
| localStorage 키 | `auto_mech_cbt_v1` (버전이 올라가도 키는 유지) |
| 백업 파일 | `{ app: "auto-mech-cbt", version, exportedAt, progress }` |

localStorage 키는 그대로 두고, 버전은 **데이터 안의 `progress.version`** 으로 판별한다.
키를 바꾸면 기존 사용자 기록이 통째로 사라지기 때문이다.

## 현재 버전: 2

```jsonc
{
  "version": 2,
  "attempts": {
    "<questionId>": {
      "selected": 3,        // 1..4, 마지막으로 고른 번호
      "correct": true,      // 그때 정답이었는지
      "ts": 1764720000000,  // 마지막 풀이 시각 (epoch ms)
      "srs": {              // v2에서 추가. 풀이할 때 값은 바꾸지 않고 필드만 보존한다.
        "due": 0,           // 다음 복습 예정일 (epoch day, 0 = 미예약)
        "interval": 0,      // 복습 간격 (일)
        "ease": 2.5,        // SM-2 난이도 계수 (기본 2.5)
        "streak": 0,        // 연속 정답 횟수
        "lapses": 0         // 틀린 횟수
      }
    }
  },
  "wrongIds": { "<questionId>": true },     // 오답노트 (정답을 맞히면 삭제)
  "bookmarks": { "<questionId>": true },    // 북마크
  "examHistory": {
    "<examNo>": {
      "score": 85,                              // 0..100
      "correctCount": 51,
      "answers": { "<questionId>": 1 },         // 그 회차에 고른 답
      "ts": 1764720000000
    }
  }
}
```

## 마이그레이션 규칙

| 입력 | 처리 |
|---|---|
| `version` 없음 (v1 저장본·백업) | `attempts[qid].srs` 를 기본값으로 채우고 version=2 로 올린다. 나머지 필드는 그대로. |
| `version` = 2 | 그대로 통과. 누락된 `srs` 하위 필드만 기본값 보충. |
| `version` > 2 (상위 버전 백업) | **필드를 버리지 않는다.** 알 수 없는 최상위 필드는 `out` 에 그대로 복사한다. |
| `attempts[qid]` 가 객체가 아님 | 그 항목만 버린다. 다른 문항은 살린다. |
| `wrongIds`/`bookmarks` 값이 falsy | 항목 삭제 (v1에서 `false` 가 남아 있을 수 있음). |
| `examHistory[no]` 가 객체가 아님 | 그 회차만 버린다. |

### 새 필드를 추가할 때 체크리스트

1. `SCHEMA_VERSION` 을 1 올린다.
2. `normalizeProgress()` 의 `out` 에 기본값을 추가한다.
3. `importBackup()` 은 **반드시 `normalizeProgress()` 를 거치게** 한다.
   (v1 시절처럼 필드를 손으로 골라 담으면 새 필드가 복원 시 사라진다.)
4. 이 문서의 예시 JSON 과 마이그레이션 표를 갱신한다.

## 호환성 약속

- **v1 백업 파일은 계속 읽힌다.** `parsed.progress || parsed` 로 두 형태를 모두 받는다.
- **앞으로 추가될 필드도 normalizeProgress 를 통과만 하면 백업·복원에 자동 포함된다.**
  예: `progress.studyLog`, `progress.settings` 를 추가해도 import 코드는 고칠 필요가 없다.
- `progress.version` 은 항상 `SCHEMA_VERSION` 으로 기록된다(백업받은 파일의 버전이 아니라).
