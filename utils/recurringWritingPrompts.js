// Stable content IDs survive repeated cycles and saved drafts. Never repurpose
// a key for another prompt; publish a new catalogue version when content changes.
const RECURRING_WRITING_START_LOCAL_DATE = '2026-12-19';
const RECURRING_WRITING_SET_KEY = 'everyday-v1';
const RECURRING_WRITING_TITLE = '오늘의 글감';
const RECURRING_WRITING_SUBTITLE = '하루 한 가지 글감으로 천천히 기록해요.';

const entries = [
  ['remaining-scene', '오늘 남겨 두고 싶은 장면', '오늘 본 장면 하나를 골라보세요. 어디에서 무엇을 보고 있었는지 한 문장부터 적어봐요.', 'short', ['오늘', '장면']],
  ['small-sound', '잠깐 귀를 기울이면', '오늘 들은 소리 하나를 떠올려보세요. 그 소리를 듣던 곳과 그때의 마음을 적어봐요.', 'essay', ['소리', '일상']],
  ['familiar-object', '곁에 오래 둔 물건', '자주 쓰거나 버리지 못한 물건 하나를 골라보세요. 언제부터 곁에 있었는지 이야기해봐요.', 'essay', ['물건', '기억']],
  ['window-view', '창밖의 작은 변화', '지금 창밖을 보거나 마지막으로 본 풍경을 떠올려보세요. 눈에 들어온 것 하나를 적어봐요.', 'poem', ['창밖', '풍경']],
  ['warm-word', '기억에 남은 한마디', '누군가에게 들었거나 내가 건넨 말 중 하나를 적어보세요. 왜 그 말이 남았는지도 좋아요.', 'short', ['한마디', '관계']],
  ['walking-route', '익숙한 길에서', '자주 걷는 길을 떠올려보세요. 처음 오는 사람에게 알려주고 싶은 작은 풍경이 있나요?', 'essay', ['산책', '길']],
  ['favorite-time', '하루 중 좋아하는 시간', '하루 중 마음이 조금 편해지는 때는 언제인가요? 그 시간의 빛과 소리를 적어봐요.', 'essay', ['시간', '취향']],
  ['taste-memory', '한 입에 떠오른 기억', '최근 먹은 음식 하나를 떠올려보세요. 맛과 함께 생각난 사람이나 장소가 있었나요?', 'essay', ['음식', '기억']],
  ['color-today', '오늘을 한 가지 색으로', '오늘에 어울리는 색 하나를 골라보세요. 그 색을 고른 이유를 짧게 남겨봐요.', 'poem', ['색', '오늘']],
  ['little-kindness', '작은 다정함 하나', '최근 주고받았거나 곁에서 본 작은 배려를 적어보세요. 아주 사소한 일이어도 괜찮아요.', 'short', ['다정함', '일상']],
  ['resting-place', '잠시 쉬어갈 자리', '마음이 분주할 때 머물고 싶은 곳이 있나요? 그곳에서 무엇을 하며 쉬고 싶은지 적어봐요.', 'essay', ['쉼', '공간']],
  ['ordinary-photo', '사진으로 남기지 않은 순간', '사진은 없지만 기억나는 장면이 있나요? 글을 읽는 사람이 볼 수 있도록 천천히 그려봐요.', 'essay', ['장면', '기록']],
  ['small-change', '어제와 조금 달랐던 것', '비슷한 하루에서도 달라진 것 하나를 찾아보세요. 내 기분이나 작은 습관이어도 좋아요.', 'short', ['변화', '하루']],
  ['favorite-scent', '냄새가 데려온 곳', '좋아하거나 익숙한 냄새를 떠올려보세요. 그 냄새와 연결된 장소를 적어봐요.', 'poem', ['향기', '장소']],
  ['unhurried-moment', '조금 천천히 했던 일', '서두르지 않고 해본 일이 있나요? 그때 새로 알아차린 것을 한 가지 남겨봐요.', 'essay', ['천천히', '관찰']],
  ['someone-today', '문득 생각난 사람', '오늘 문득 떠오른 사람에게 짧은 안부를 적어보세요. 보내지 않을 편지여도 괜찮아요.', 'short', ['안부', '편지']],
  ['pocket-list', '주머니에 넣어두고 싶은 것', '오늘의 기분을 위해 작은 것 세 가지를 챙긴다면 무엇일까요? 그중 하나를 골라 이야기해봐요.', 'essay', ['작은것', '취향']],
  ['weather-mood', '날씨와 나란히', '오늘의 날씨를 마음과 함께 적어보세요. 닮은 점이 있어도, 전혀 달라도 괜찮아요.', 'poem', ['날씨', '마음']],
  ['first-try', '작게 시작해본 일', '최근 처음 해봤거나 다시 시작한 일이 있나요? 시작하기 직전과 직후의 마음을 적어봐요.', 'essay', ['시작', '경험']],
  ['quiet-joy', '나만 아는 작은 즐거움', '다른 사람에게는 평범해도 나에게는 즐거운 일이 있나요? 어떤 순간인지 소개해봐요.', 'short', ['즐거움', '취향']],
  ['room-corner', '방 한쪽의 이야기', '자주 머무는 공간의 한쪽을 골라보세요. 그곳에 놓인 것들로 나를 소개해봐요.', 'essay', ['공간', '나']],
  ['waiting-time', '기다리는 동안', '누군가나 무언가를 기다리던 시간을 떠올려보세요. 그때 무엇을 보고 어떤 생각을 했나요?', 'essay', ['기다림', '생각']],
  ['light-shadow', '빛이 머문 자리', '오늘 빛이나 그림자가 눈에 들어온 순간을 적어보세요. 짧은 묘사만으로도 좋아요.', 'poem', ['빛', '그림자']],
  ['thank-myself', '나에게 건네는 말', '오늘의 나에게 한마디를 건넨다면 무슨 말을 하고 싶나요? 애쓰지 않은 날에도 적어봐요.', 'short', ['나에게', '한마디']],
  ['shared-table', '함께한 자리', '누군가와 식사하거나 이야기를 나누던 자리를 떠올려보세요. 기억나는 표정 하나를 적어봐요.', 'essay', ['함께', '관계']],
  ['small-question', '요즘 궁금한 것', '요즘 자꾸 떠오르는 질문이 있나요? 답을 찾지 않아도 괜찮으니 질문부터 남겨봐요.', 'short', ['질문', '생각']],
  ['different-view', '다르게 보인 익숙함', '익숙한 것을 새롭게 본 적이 있나요? 무엇이 어떻게 다르게 보였는지 적어봐요.', 'essay', ['시선', '발견']],
  ['free-space', '비워두고 싶은 시간', '아무 일정도 없는 시간이 생긴다면 어떻게 보내고 싶나요? 그 시간을 상상하며 적어봐요.', 'essay', ['여백', '시간']],
  ['tomorrow-note', '내일의 나에게 메모', '내일 기억했으면 하는 작은 일이나 말을 남겨보세요. 해야 할 일 대신 바라는 장면도 좋아요.', 'short', ['내일', '메모']],
  ['read-again', '다시 읽고 싶은 오늘', '시간이 지난 뒤 오늘을 다시 읽는다면 어떤 이야기가 남아 있으면 좋을까요? 한 문장으로 적어봐요.', 'short', ['오늘', '기록']],
];

const RECURRING_WRITING_PROMPTS = entries.map(([key, title, body, defaultCategory, suggestedHashtags], index) => ({
  key: `everyday-v1-${key}`, day: index + 1, title, body, defaultCategory, suggestedHashtags,
}));

module.exports = {
  RECURRING_WRITING_START_LOCAL_DATE,
  RECURRING_WRITING_SET_KEY,
  RECURRING_WRITING_TITLE,
  RECURRING_WRITING_SUBTITLE,
  RECURRING_WRITING_PROMPTS,
};
