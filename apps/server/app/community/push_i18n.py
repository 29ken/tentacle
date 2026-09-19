"""The words on a lock-screen push, in the player's language.

A push is composed HERE, on the server, at the moment of the act — the app is
closed, so nothing on the phone can translate it. Every alert the community
routers send goes through one of the templates below, rendered per device in the
language that device registered with (``device_tokens.locale``; see
``notifications.register_device``). A device that registered before the column
existed, or with a language the app does not ship, reads English.

This is a second copy of a handful of the client's dictionary sentences, and it
has to be: the client's tables are keyed by rendered English and live in the
bundle. Where the same sentence exists there its translation is copied verbatim
so the inbox line and the banner that announced it say the same thing; the rest
were translated for this file and are marked ``# review`` the way a dictionary
entry that has not been read by a native speaker would be.

Placeholders are ``{who}``, ``{cls}``, ``{title}``, ``{text}``, ``{score}`` —
``str.format_map`` with a default so a template can never raise over a missing
name, and user-supplied text (a class name, a comment) is a VALUE, never part of
the template, so braces in it are inert.
"""

from __future__ import annotations

from dataclasses import dataclass, field

# The languages the app ships, as apps/app/src/i18n.ts LOCALES lists them. A
# registration's BCP-47 tag is reduced to its primary subtag and matched here;
# anything else is English.
SUPPORTED_LOCALES: tuple[str, ...] = ("en", "es", "fr", "de", "it", "ru", "zh", "ja", "ko")
DEFAULT_LOCALE = "en"


def normalize_locale(tag: str | None) -> str:
    """``"ko-KR"`` → ``"ko"``; ``"zh-Hant-TW"`` → ``"zh"``; anything the app does
    not ship — or nothing at all — → ``"en"``. Case-insensitive, whitespace
    ignored, and never raises on junk: the value comes straight off a request."""
    if not tag:
        return DEFAULT_LOCALE
    primary = tag.strip().replace("_", "-").split("-", 1)[0].lower()
    return primary if primary in SUPPORTED_LOCALES else DEFAULT_LOCALE


@dataclass(frozen=True)
class Message:
    """A push before it has a language: which template, and what fills it."""

    key: str
    params: dict[str, str] = field(default_factory=dict)


class _Defaulting(dict):
    """``format_map`` source that leaves an unknown placeholder blank rather than
    raising — a template edit must never turn every push of that kind into a
    logged exception."""

    def __missing__(self, key: str) -> str:
        return ""


# key → locale → (title, body). English is the source; every other language
# carries every key (the test enforces it), so a lookup never has to fall back
# mid-message and mix languages inside one banner.
TEMPLATES: dict[str, dict[str, tuple[str, str]]] = {
    "join_request": {
        "en": ("Join request", "{who} wants to join {cls}"),
        "es": ("Solicitud de ingreso", "{who} quiere unirse a {cls}"),
        "fr": ("Demande d'adhésion", "{who} souhaite rejoindre {cls}"),
        "de": ("Beitrittsanfrage", "{who} möchte {cls} beitreten"),
        "it": ("Richiesta di adesione", "{who} vuole unirsi a {cls}"),
        "ru": ("Запрос на вступление", "{who} хочет присоединиться к {cls}"),
        "zh": ("加入请求", "{who} 想要加入 {cls}"),
        "ja": ("参加リクエスト", "{who}が{cls}への参加を希望しています"),
        "ko": ("참여 요청", "{who}님이 {cls}에 참여를 원합니다"),
    },
    "joined": {
        "en": ("You're in", "You've joined {cls}"),
        "es": ("Ya estás dentro", "Te has unido a {cls}"),
        "fr": ("Vous êtes dedans", "Vous avez rejoint {cls}"),
        "de": ("Du bist drin", "Du bist {cls} beigetreten"),
        "it": ("Sei dentro", "Ti sei unito a {cls}"),
        "ru": ("Вы приняты", "Вы присоединились к {cls}"),
        "zh": ("你已加入", "你已加入 {cls}"),
        "ja": ("参加できました", "{cls}に参加しました"),
        "ko": ("참여 완료", "{cls}에 참여했습니다"),
    },
    "homework": {
        # The body is the assignment's title, verbatim: it is the teacher's words.
        "en": ("New homework · {cls}", "{title}"),
        "es": ("Nueva tarea · {cls}", "{title}"),
        "fr": ("Nouveau devoir · {cls}", "{title}"),
        "de": ("Neue Hausaufgabe · {cls}", "{title}"),
        "it": ("Nuovi compiti · {cls}", "{title}"),
        "ru": ("Новое задание · {cls}", "{title}"),
        "zh": ("新作业 · {cls}", "{title}"),
        "ja": ("新しい宿題 · {cls}", "{title}"),
        "ko": ("새 숙제 · {cls}", "{title}"),
    },
    "class_post": {
        # Both halves are the teacher's own words (the class name and the post);
        # routed through here so every push has one composition path.
        loc: ("{cls}", "{text}") for loc in SUPPORTED_LOCALES
    },
    "submission_graded": {
        "en": ("Homework turned in", "{who} submitted {title} · {score}"),
        "es": ("Tarea entregada", "{who} entregó {title} · {score}"),
        "fr": ("Devoir rendu", "{who} a rendu {title} · {score}"),
        "de": ("Hausaufgabe abgegeben", "{who} hat {title} abgegeben · {score}"),
        "it": ("Compiti consegnati", "{who} ha consegnato {title} · {score}"),
        "ru": ("Задание сдано", "{who} сдал(а) {title} · {score}"),
        "zh": ("作业已提交", "{who} 提交了 {title} · {score}"),
        "ja": ("宿題が提出されました", "{who}が{title}を提出しました · {score}"),
        "ko": ("숙제 제출", "{who}님이 {title}을(를) 제출했습니다 · {score}"),
    },
    "submission_unmarked": {
        "en": ("Homework turned in", "{who} submitted {title} — ready to mark"),
        "es": ("Tarea entregada", "{who} entregó {title} — lista para calificar"),
        "fr": ("Devoir rendu", "{who} a rendu {title} — à noter"),
        "de": ("Hausaufgabe abgegeben", "{who} hat {title} abgegeben — bereit zur Bewertung"),
        "it": ("Compiti consegnati", "{who} ha consegnato {title} — da valutare"),
        "ru": ("Задание сдано", "{who} сдал(а) {title} — ждёт оценки"),
        "zh": ("作业已提交", "{who} 提交了 {title}——等待评分"),
        "ja": ("宿題が提出されました", "{who}が{title}を提出しました — 採点待ち"),
        "ko": ("숙제 제출", "{who}님이 {title}을(를) 제출했습니다 — 채점 대기"),
    },
    "like": {
        "en": ("New like", "{who} liked your post"),
        "es": ("Nuevo me gusta", "A {who} le gustó tu publicación"),
        "fr": ("Nouveau j'aime", "{who} a aimé votre publication"),
        "de": ("Neues Gefällt mir", "{who} gefällt dein Beitrag"),
        "it": ("Nuovo mi piace", "A {who} piace il tuo post"),
        "ru": ("Новая отметка «нравится»", "{who} оценил вашу публикацию"),
        "zh": ("新的赞", "{who} 赞了你的帖子"),
        "ja": ("新しいいいね", "{who}があなたの投稿にいいねしました"),
        "ko": ("새 좋아요", "{who}님이 회원님의 게시물을 좋아합니다"),
    },
    "comment": {
        # The body is the comment itself, verbatim.
        "en": ("{who} commented", "{text}"),
        "es": ("{who} comentó", "{text}"),
        "fr": ("{who} a commenté", "{text}"),
        "de": ("{who} hat kommentiert", "{text}"),
        "it": ("{who} ha commentato", "{text}"),
        "ru": ("{who} оставил комментарий", "{text}"),
        "zh": ("{who} 发表了评论", "{text}"),
        "ja": ("{who}がコメントしました", "{text}"),
        "ko": ("{who}님이 댓글을 남겼습니다", "{text}"),
    },
    "follow": {
        "en": ("New follower", "{who} started following you"),
        "es": ("Nuevo seguidor", "{who} empezó a seguirte"),
        "fr": ("Nouvel abonné", "{who} a commencé à vous suivre"),
        "de": ("Neuer Follower", "{who} folgt dir jetzt"),
        "it": ("Nuovo follower", "{who} ha iniziato a seguirti"),
        "ru": ("Новый подписчик", "{who} подписался на вас"),
        "zh": ("新粉丝", "{who} 开始关注你"),
        "ja": ("新しいフォロワー", "{who}があなたをフォローしました"),
        "ko": ("새 팔로워", "{who}님이 회원님을 팔로우하기 시작했습니다"),
    },
    "report": {
        # review: no client sentence to copy from.
        "en": ("Something was reported", "A student in your class was reported."),
        "es": ("Se ha reportado algo", "Un estudiante de tu clase fue reportado."),
        "fr": ("Un signalement a été fait", "Un élève de votre classe a été signalé."),
        "de": ("Etwas wurde gemeldet", "Ein Schüler in deiner Klasse wurde gemeldet."),
        "it": ("È stato segnalato qualcosa", "Uno studente della tua classe è stato segnalato."),
        "ru": ("Поступила жалоба", "На ученика вашего класса поступила жалоба."),
        "zh": ("有内容被举报", "你班上的一名学生被举报了。"),
        "ja": ("報告がありました", "あなたのクラスの生徒が報告されました。"),
        "ko": ("신고가 접수되었습니다", "수업의 학생이 신고되었습니다."),
    },
}


def render(message: Message, locale: str | None) -> tuple[str, str]:
    """The ``(title, body)`` for one device. An unknown key is a programming error
    and raises (the caller's test would catch it); an unknown or missing locale is
    the everyday case for an old registration and reads English."""
    per_locale = TEMPLATES[message.key]
    title, body = per_locale.get(normalize_locale(locale), per_locale[DEFAULT_LOCALE])
    params = _Defaulting(message.params)
    return title.format_map(params), body.format_map(params)
