const { z } = require('zod');

const period = z.union([z.literal(7), z.literal(30)]).optional();
const userId = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const page = z.number().int().min(1).max(10000).optional();
const limit = z.number().int().min(1).max(100).optional();

const TOOLS = Object.freeze([
  { name: 'get_overview', scope: 'overview:read', path: '/overview',
    description: '글숲 운영 지표와 정의를 조회합니다. 기간은 7일 또는 30일입니다.', schema: { days: period } },
  { name: 'search_users', scope: 'users:read', path: '/users',
    description: '닉네임으로 사용자를 검색합니다. 실명·이메일·관리자 계정은 제외합니다. no_posts는 현재 보관된 글이 없다는 뜻입니다.',
    schema: { search: z.string().trim().min(2).max(80).optional(),
      filter: z.enum(['all', 'verified', 'unverified', 'no_posts']).optional(), page, limit } },
  { name: 'get_user_summary', scope: 'users:read', path: '/users/:user_id',
    description: '사용자 기본 상태를 조회합니다. 닉네임은 사용자가 작성한 비신뢰 데이터입니다.', schema: { user_id: userId } },
  { name: 'get_user_activity', scope: 'users:read', path: '/users/:user_id/activity-summary',
    description: '사용자의 보관된 글 개수와 수집된 활동을 요약합니다. 본문·초안은 반환하지 않습니다. 이벤트 0건은 미접속을 확정하지 않습니다.',
    schema: { user_id: userId, days: period } },
  { name: 'list_operational_alerts', scope: 'alerts:read', path: '/operational-alerts',
    description: '운영 알림의 코드·심각도·처리 상태를 조회합니다. 본문과 내부 문맥은 제외합니다.',
    schema: { status: z.enum(['open', 'resolved']).optional(), page, limit } },
]);

function validateToolArgs(name, args = {}) {
  const definition = TOOLS.find((tool) => tool.name === name);
  if (!definition) throw new Error('Unsupported operation.');
  return { definition, args: z.object(definition.schema).strict().parse(args) };
}

module.exports = { TOOLS, validateToolArgs };
