--
-- PostgreSQL database dump
--


-- Dumped from database version 18.4 (Homebrew)
-- Dumped by pg_dump version 18.4 (Homebrew)

SET statement_timeout = 0;
SET lock_timeout = 0;
SET idle_in_transaction_session_timeout = 0;
-- pg_dump 18 emits `SET transaction_timeout = 0` here. The parameter is new in
-- PostgreSQL 17, and we target 16 (Aurora Serverless v2's auto-pause needs
-- >= 16.3 — see infra/aws/db.yaml), so applying it fails with
-- 'unrecognized configuration parameter'. Dropping it costs nothing: 0 is the
-- default, so the line was a no-op wherever it did work.
-- If you regenerate this dump, do it with pg_dump 16 or strip the line again.
SET client_encoding = 'UTF8';
SET standard_conforming_strings = on;
SELECT pg_catalog.set_config('search_path', '', false);
SET check_function_bodies = false;
SET xmloption = content;
SET client_min_messages = warning;
SET row_security = off;

SET default_tablespace = '';

SET default_table_access_method = heap;

--
-- Name: assignment_done; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.assignment_done (
    assignment_id integer NOT NULL,
    user_id integer NOT NULL,
    done_at text NOT NULL
);


--
-- Name: assignments; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.assignments (
    id integer NOT NULL,
    classroom_id integer NOT NULL,
    author_id integer NOT NULL,
    title text NOT NULL,
    body text DEFAULT ''::text NOT NULL,
    piece_title text,
    piece_source text,
    piece_ext_id text,
    piece_composer text,
    piece_instrument text,
    piece_kind text,
    piece_musicxml_url text,
    due_at text,
    created_at text NOT NULL
);


--
-- Name: assignments_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.assignments_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: assignments_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.assignments_id_seq OWNED BY public.assignments.id;


--
-- Name: classroom_members; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.classroom_members (
    classroom_id integer NOT NULL,
    user_id integer NOT NULL,
    role text DEFAULT 'student'::text NOT NULL,
    status text DEFAULT 'active'::text NOT NULL,
    joined_at text NOT NULL
);


--
-- Name: classrooms; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.classrooms (
    id integer NOT NULL,
    owner_id integer NOT NULL,
    name text NOT NULL,
    code text NOT NULL,
    created_at text NOT NULL,
    updated_at text NOT NULL
);


--
-- Name: classrooms_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.classrooms_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: classrooms_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.classrooms_id_seq OWNED BY public.classrooms.id;


--
-- Name: comments; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.comments (
    id integer NOT NULL,
    post_id integer NOT NULL,
    user_id integer NOT NULL,
    text text NOT NULL,
    created_at text NOT NULL
);


--
-- Name: comments_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.comments_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: comments_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.comments_id_seq OWNED BY public.comments.id;


--
-- Name: email_verifications; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.email_verifications (
    user_id integer NOT NULL,
    code_hash text NOT NULL,
    email text NOT NULL,
    expires_at text NOT NULL,
    attempts integer DEFAULT 0 NOT NULL,
    created_at text NOT NULL
);


--
-- Name: events; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.events (
    id integer NOT NULL,
    user_id integer,
    session_id text,
    name text NOT NULL,
    props text DEFAULT '{}'::text NOT NULL,
    platform text DEFAULT ''::text NOT NULL,
    app_version text DEFAULT ''::text NOT NULL,
    client_ts text,
    server_ts text DEFAULT to_char((now() AT TIME ZONE 'UTC'::text), 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'::text) NOT NULL
);


--
-- Name: events_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.events_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: events_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.events_id_seq OWNED BY public.events.id;


--
-- Name: follows; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.follows (
    follower_id integer NOT NULL,
    followee_id integer NOT NULL,
    created_at text NOT NULL
);


--
-- Name: lesson_jobs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.lesson_jobs (
    id text NOT NULL,
    user_id integer,
    status text DEFAULT 'queued'::text NOT NULL,
    stage text DEFAULT 'queued'::text NOT NULL,
    progress integer DEFAULT 0 NOT NULL,
    result text,
    error text,
    error_kind text DEFAULT ''::text NOT NULL,
    audio_seconds real DEFAULT 0 NOT NULL,
    cost_cents real DEFAULT 0 NOT NULL,
    provider text DEFAULT ''::text NOT NULL,
    created_at text DEFAULT to_char((now() AT TIME ZONE 'UTC'::text), 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'::text) NOT NULL,
    updated_at text DEFAULT to_char((now() AT TIME ZONE 'UTC'::text), 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'::text) NOT NULL
);


--
-- Name: likes; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.likes (
    post_id integer NOT NULL,
    user_id integer NOT NULL,
    created_at text NOT NULL
);


--
-- Name: posts; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.posts (
    id integer NOT NULL,
    user_id integer NOT NULL,
    caption text NOT NULL,
    piece_title text,
    score real,
    kind text,
    greens integer,
    yellows integer,
    reds integer,
    created_at text NOT NULL
);


--
-- Name: posts_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.posts_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: posts_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.posts_id_seq OWNED BY public.posts.id;


--
-- Name: practice_minutes; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.practice_minutes (
    user_id integer NOT NULL,
    day text NOT NULL,
    minutes integer DEFAULT 0 NOT NULL,
    updated_at text NOT NULL
);


--
-- Name: practice_state; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.practice_state (
    user_id integer NOT NULL,
    data text NOT NULL,
    updated_at text NOT NULL
);


--
-- Name: repertoire; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.repertoire (
    id integer NOT NULL,
    user_id integer NOT NULL,
    source text NOT NULL,
    ext_id text NOT NULL,
    title text NOT NULL,
    composer text,
    instrument text,
    kind text,
    musicxml_url text NOT NULL,
    created_at text NOT NULL
);


--
-- Name: repertoire_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.repertoire_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: repertoire_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.repertoire_id_seq OWNED BY public.repertoire.id;


--
-- Name: reports; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.reports (
    id integer NOT NULL,
    reporter_id integer NOT NULL,
    target_type text NOT NULL,
    target_id integer NOT NULL,
    reason text NOT NULL,
    note text DEFAULT ''::text NOT NULL,
    status text DEFAULT 'open'::text NOT NULL,
    created_at text NOT NULL
);


--
-- Name: reports_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.reports_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: reports_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.reports_id_seq OWNED BY public.reports.id;


--
-- Name: sessions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.sessions (
    token_hash text NOT NULL,
    user_id integer NOT NULL,
    created_at text NOT NULL
);


--
-- Name: student_assignments; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.student_assignments (
    user_id integer NOT NULL,
    day text NOT NULL,
    experiment text NOT NULL,
    arm text NOT NULL,
    created_at text NOT NULL
);


--
-- Name: student_goals; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.student_goals (
    id text NOT NULL,
    user_id integer NOT NULL,
    status text NOT NULL,
    payload text NOT NULL,
    updated_at text NOT NULL
);


--
-- Name: student_hypotheses; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.student_hypotheses (
    user_id integer NOT NULL,
    id text NOT NULL,
    payload text NOT NULL,
    updated_at text NOT NULL
);


--
-- Name: student_meta; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.student_meta (
    user_id integer NOT NULL,
    learning_profile text DEFAULT '{}'::text NOT NULL,
    stats text DEFAULT '{}'::text NOT NULL,
    updated_at text NOT NULL
);


--
-- Name: student_progress_snapshots; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.student_progress_snapshots (
    id text NOT NULL,
    user_id integer NOT NULL,
    taken_at text NOT NULL,
    payload text NOT NULL
);


--
-- Name: student_recommendations; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.student_recommendations (
    id text NOT NULL,
    user_id integer NOT NULL,
    status text NOT NULL,
    created_at text NOT NULL,
    payload text NOT NULL
);


--
-- Name: student_sessions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.student_sessions (
    id text NOT NULL,
    user_id integer NOT NULL,
    started_at text NOT NULL,
    payload text NOT NULL,
    schema_version integer NOT NULL
);


--
-- Name: student_skill_history; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.student_skill_history (
    user_id integer NOT NULL,
    skill_id text NOT NULL,
    observed_at text NOT NULL,
    level real,
    confidence real,
    session_id text NOT NULL,
    obs_value real,
    weight real,
    source text
);


--
-- Name: student_skill_state; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.student_skill_state (
    user_id integer NOT NULL,
    skill_id text NOT NULL,
    payload text NOT NULL,
    updated_at text NOT NULL
);


--
-- Name: student_teacher_notes; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.student_teacher_notes (
    id text NOT NULL,
    user_id integer NOT NULL,
    created_at text NOT NULL,
    payload text NOT NULL
);


--
-- Name: studio_comments; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.studio_comments (
    id integer NOT NULL,
    studio_id integer NOT NULL,
    user_id integer NOT NULL,
    text text NOT NULL,
    created_at text NOT NULL
);


--
-- Name: studio_comments_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.studio_comments_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: studio_comments_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.studio_comments_id_seq OWNED BY public.studio_comments.id;


--
-- Name: studio_presence; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.studio_presence (
    studio_id integer NOT NULL,
    user_id integer NOT NULL,
    role text DEFAULT 'visitor'::text NOT NULL,
    current_tool text DEFAULT ''::text NOT NULL,
    on_break integer DEFAULT 0 NOT NULL,
    joined_at text NOT NULL,
    last_seen_at text NOT NULL
);


--
-- Name: studios; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.studios (
    id integer NOT NULL,
    owner_id integer NOT NULL,
    name text DEFAULT ''::text NOT NULL,
    visibility text DEFAULT 'private'::text NOT NULL,
    created_at text NOT NULL,
    updated_at text NOT NULL
);


--
-- Name: studios_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.studios_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: studios_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.studios_id_seq OWNED BY public.studios.id;


--
-- Name: user_blocks; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.user_blocks (
    blocker_id integer NOT NULL,
    blocked_id integer NOT NULL,
    created_at text NOT NULL
);


--
-- Name: user_scores; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.user_scores (
    id integer NOT NULL,
    ext_id text NOT NULL,
    user_id integer NOT NULL,
    title text DEFAULT ''::text NOT NULL,
    composer text,
    instrument text,
    xml text NOT NULL,
    bytes integer DEFAULT 0 NOT NULL,
    created_at text DEFAULT to_char((now() AT TIME ZONE 'UTC'::text), 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'::text) NOT NULL
);


--
-- Name: user_scores_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.user_scores_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: user_scores_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.user_scores_id_seq OWNED BY public.user_scores.id;


--
-- Name: users; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.users (
    id integer NOT NULL,
    username text NOT NULL,
    display_name text NOT NULL,
    bio text DEFAULT ''::text NOT NULL,
    instrument text DEFAULT ''::text NOT NULL,
    xp integer DEFAULT 0 NOT NULL,
    badges text DEFAULT '[]'::text NOT NULL,
    featured_badges text DEFAULT '[]'::text NOT NULL,
    avatar text DEFAULT ''::text NOT NULL,
    email text,
    email_verified integer DEFAULT 0 NOT NULL,
    google_sub text,
    firebase_uid text,
    pass_salt bytea NOT NULL,
    pass_hash bytea NOT NULL,
    created_at text NOT NULL,
    birth_year integer,
    tos_accepted_at text,
    tos_version text,
    consent_status text DEFAULT 'none'::text NOT NULL,
    role text DEFAULT 'student'::text NOT NULL
);


--
-- Name: users_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.users_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: users_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.users_id_seq OWNED BY public.users.id;


--
-- Name: assignments id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.assignments ALTER COLUMN id SET DEFAULT nextval('public.assignments_id_seq'::regclass);


--
-- Name: classrooms id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.classrooms ALTER COLUMN id SET DEFAULT nextval('public.classrooms_id_seq'::regclass);


--
-- Name: comments id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.comments ALTER COLUMN id SET DEFAULT nextval('public.comments_id_seq'::regclass);


--
-- Name: events id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.events ALTER COLUMN id SET DEFAULT nextval('public.events_id_seq'::regclass);


--
-- Name: posts id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.posts ALTER COLUMN id SET DEFAULT nextval('public.posts_id_seq'::regclass);


--
-- Name: repertoire id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.repertoire ALTER COLUMN id SET DEFAULT nextval('public.repertoire_id_seq'::regclass);


--
-- Name: reports id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.reports ALTER COLUMN id SET DEFAULT nextval('public.reports_id_seq'::regclass);


--
-- Name: studio_comments id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_comments ALTER COLUMN id SET DEFAULT nextval('public.studio_comments_id_seq'::regclass);


--
-- Name: studios id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studios ALTER COLUMN id SET DEFAULT nextval('public.studios_id_seq'::regclass);


--
-- Name: user_scores id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.user_scores ALTER COLUMN id SET DEFAULT nextval('public.user_scores_id_seq'::regclass);


--
-- Name: users id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.users ALTER COLUMN id SET DEFAULT nextval('public.users_id_seq'::regclass);


--
-- Name: assignment_done assignment_done_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.assignment_done
    ADD CONSTRAINT assignment_done_pkey PRIMARY KEY (assignment_id, user_id);


--
-- Name: assignments assignments_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.assignments
    ADD CONSTRAINT assignments_pkey PRIMARY KEY (id);


--
-- Name: classroom_members classroom_members_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.classroom_members
    ADD CONSTRAINT classroom_members_pkey PRIMARY KEY (classroom_id, user_id);


--
-- Name: classrooms classrooms_code_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.classrooms
    ADD CONSTRAINT classrooms_code_key UNIQUE (code);


--
-- Name: classrooms classrooms_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.classrooms
    ADD CONSTRAINT classrooms_pkey PRIMARY KEY (id);


--
-- Name: comments comments_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.comments
    ADD CONSTRAINT comments_pkey PRIMARY KEY (id);


--
-- Name: email_verifications email_verifications_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.email_verifications
    ADD CONSTRAINT email_verifications_pkey PRIMARY KEY (user_id);


--
-- Name: events events_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.events
    ADD CONSTRAINT events_pkey PRIMARY KEY (id);


--
-- Name: follows follows_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.follows
    ADD CONSTRAINT follows_pkey PRIMARY KEY (follower_id, followee_id);


--
-- Name: lesson_jobs lesson_jobs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.lesson_jobs
    ADD CONSTRAINT lesson_jobs_pkey PRIMARY KEY (id);


--
-- Name: likes likes_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.likes
    ADD CONSTRAINT likes_pkey PRIMARY KEY (post_id, user_id);


--
-- Name: posts posts_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.posts
    ADD CONSTRAINT posts_pkey PRIMARY KEY (id);


--
-- Name: practice_minutes practice_minutes_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.practice_minutes
    ADD CONSTRAINT practice_minutes_pkey PRIMARY KEY (user_id, day);


--
-- Name: practice_state practice_state_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.practice_state
    ADD CONSTRAINT practice_state_pkey PRIMARY KEY (user_id);


--
-- Name: repertoire repertoire_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.repertoire
    ADD CONSTRAINT repertoire_pkey PRIMARY KEY (id);


--
-- Name: repertoire repertoire_user_id_source_ext_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.repertoire
    ADD CONSTRAINT repertoire_user_id_source_ext_id_key UNIQUE (user_id, source, ext_id);


--
-- Name: reports reports_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.reports
    ADD CONSTRAINT reports_pkey PRIMARY KEY (id);


--
-- Name: reports reports_reporter_id_target_type_target_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.reports
    ADD CONSTRAINT reports_reporter_id_target_type_target_id_key UNIQUE (reporter_id, target_type, target_id);


--
-- Name: sessions sessions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sessions
    ADD CONSTRAINT sessions_pkey PRIMARY KEY (token_hash);


--
-- Name: student_assignments student_assignments_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.student_assignments
    ADD CONSTRAINT student_assignments_pkey PRIMARY KEY (user_id, day, experiment);


--
-- Name: student_goals student_goals_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.student_goals
    ADD CONSTRAINT student_goals_pkey PRIMARY KEY (id);


--
-- Name: student_hypotheses student_hypotheses_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.student_hypotheses
    ADD CONSTRAINT student_hypotheses_pkey PRIMARY KEY (user_id, id);


--
-- Name: student_meta student_meta_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.student_meta
    ADD CONSTRAINT student_meta_pkey PRIMARY KEY (user_id);


--
-- Name: student_progress_snapshots student_progress_snapshots_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.student_progress_snapshots
    ADD CONSTRAINT student_progress_snapshots_pkey PRIMARY KEY (id);


--
-- Name: student_recommendations student_recommendations_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.student_recommendations
    ADD CONSTRAINT student_recommendations_pkey PRIMARY KEY (id);


--
-- Name: student_sessions student_sessions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.student_sessions
    ADD CONSTRAINT student_sessions_pkey PRIMARY KEY (id);


--
-- Name: student_skill_state student_skill_state_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.student_skill_state
    ADD CONSTRAINT student_skill_state_pkey PRIMARY KEY (user_id, skill_id);


--
-- Name: student_teacher_notes student_teacher_notes_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.student_teacher_notes
    ADD CONSTRAINT student_teacher_notes_pkey PRIMARY KEY (id);


--
-- Name: studio_comments studio_comments_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_comments
    ADD CONSTRAINT studio_comments_pkey PRIMARY KEY (id);


--
-- Name: studio_presence studio_presence_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_presence
    ADD CONSTRAINT studio_presence_pkey PRIMARY KEY (studio_id, user_id);


--
-- Name: studios studios_owner_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studios
    ADD CONSTRAINT studios_owner_id_key UNIQUE (owner_id);


--
-- Name: studios studios_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studios
    ADD CONSTRAINT studios_pkey PRIMARY KEY (id);


--
-- Name: user_blocks user_blocks_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.user_blocks
    ADD CONSTRAINT user_blocks_pkey PRIMARY KEY (blocker_id, blocked_id);


--
-- Name: user_scores user_scores_ext_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.user_scores
    ADD CONSTRAINT user_scores_ext_id_key UNIQUE (ext_id);


--
-- Name: user_scores user_scores_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.user_scores
    ADD CONSTRAINT user_scores_pkey PRIMARY KEY (id);


--
-- Name: users users_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.users
    ADD CONSTRAINT users_pkey PRIMARY KEY (id);


--
-- Name: users users_username_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.users
    ADD CONSTRAINT users_username_key UNIQUE (username);


--
-- Name: idx_assignments_class; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_assignments_class ON public.assignments USING btree (classroom_id, id DESC);


--
-- Name: idx_classroom_members_user; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_classroom_members_user ON public.classroom_members USING btree (user_id);


--
-- Name: idx_classrooms_owner; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_classrooms_owner ON public.classrooms USING btree (owner_id, id DESC);


--
-- Name: idx_comments_post; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_comments_post ON public.comments USING btree (post_id, id);


--
-- Name: idx_events_name; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_events_name ON public.events USING btree (name);


--
-- Name: idx_events_server_ts; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_events_server_ts ON public.events USING btree (server_ts);


--
-- Name: idx_events_user; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_events_user ON public.events USING btree (user_id);


--
-- Name: idx_follows_followee; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_follows_followee ON public.follows USING btree (followee_id);


--
-- Name: idx_lesson_jobs_status; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_lesson_jobs_status ON public.lesson_jobs USING btree (status);


--
-- Name: idx_lesson_jobs_user_created; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_lesson_jobs_user_created ON public.lesson_jobs USING btree (user_id, created_at);


--
-- Name: idx_posts_user; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_posts_user ON public.posts USING btree (user_id, id DESC);


--
-- Name: idx_practice_minutes_day; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_practice_minutes_day ON public.practice_minutes USING btree (day);


--
-- Name: idx_repertoire_user; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_repertoire_user ON public.repertoire USING btree (user_id, id DESC);


--
-- Name: idx_sessions_user; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_sessions_user ON public.sessions USING btree (user_id);


--
-- Name: idx_student_goals_user; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_student_goals_user ON public.student_goals USING btree (user_id, status);


--
-- Name: idx_student_notes_user; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_student_notes_user ON public.student_teacher_notes USING btree (user_id, created_at DESC);


--
-- Name: idx_student_recs_user; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_student_recs_user ON public.student_recommendations USING btree (user_id, status, created_at DESC);


--
-- Name: idx_student_sessions_user; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_student_sessions_user ON public.student_sessions USING btree (user_id, started_at DESC);


--
-- Name: idx_student_skill_history_user; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_student_skill_history_user ON public.student_skill_history USING btree (user_id, skill_id, observed_at);


--
-- Name: idx_student_snapshots_user; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_student_snapshots_user ON public.student_progress_snapshots USING btree (user_id, taken_at DESC);


--
-- Name: idx_studio_comments_studio; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_studio_comments_studio ON public.studio_comments USING btree (studio_id, id);


--
-- Name: idx_studio_presence_seen; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_studio_presence_seen ON public.studio_presence USING btree (last_seen_at);


--
-- Name: idx_user_blocks_blocked; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_user_blocks_blocked ON public.user_blocks USING btree (blocked_id);


--
-- Name: idx_user_scores_owner; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_user_scores_owner ON public.user_scores USING btree (user_id, created_at);


--
-- Name: idx_users_firebase_uid; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX idx_users_firebase_uid ON public.users USING btree (firebase_uid);


--
-- Name: idx_users_google_sub; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX idx_users_google_sub ON public.users USING btree (google_sub);


--
-- Name: idx_users_verified_email; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX idx_users_verified_email ON public.users USING btree (email) WHERE (email_verified = 1);


--
-- Name: assignment_done assignment_done_assignment_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.assignment_done
    ADD CONSTRAINT assignment_done_assignment_id_fkey FOREIGN KEY (assignment_id) REFERENCES public.assignments(id) ON DELETE CASCADE;


--
-- Name: assignment_done assignment_done_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.assignment_done
    ADD CONSTRAINT assignment_done_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;


--
-- Name: assignments assignments_author_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.assignments
    ADD CONSTRAINT assignments_author_id_fkey FOREIGN KEY (author_id) REFERENCES public.users(id) ON DELETE CASCADE;


--
-- Name: assignments assignments_classroom_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.assignments
    ADD CONSTRAINT assignments_classroom_id_fkey FOREIGN KEY (classroom_id) REFERENCES public.classrooms(id) ON DELETE CASCADE;


--
-- Name: classroom_members classroom_members_classroom_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.classroom_members
    ADD CONSTRAINT classroom_members_classroom_id_fkey FOREIGN KEY (classroom_id) REFERENCES public.classrooms(id) ON DELETE CASCADE;


--
-- Name: classroom_members classroom_members_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.classroom_members
    ADD CONSTRAINT classroom_members_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;


--
-- Name: classrooms classrooms_owner_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.classrooms
    ADD CONSTRAINT classrooms_owner_id_fkey FOREIGN KEY (owner_id) REFERENCES public.users(id) ON DELETE CASCADE;


--
-- Name: comments comments_post_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.comments
    ADD CONSTRAINT comments_post_id_fkey FOREIGN KEY (post_id) REFERENCES public.posts(id) ON DELETE CASCADE;


--
-- Name: comments comments_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.comments
    ADD CONSTRAINT comments_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;


--
-- Name: email_verifications email_verifications_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.email_verifications
    ADD CONSTRAINT email_verifications_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;


--
-- Name: follows follows_followee_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.follows
    ADD CONSTRAINT follows_followee_id_fkey FOREIGN KEY (followee_id) REFERENCES public.users(id) ON DELETE CASCADE;


--
-- Name: follows follows_follower_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.follows
    ADD CONSTRAINT follows_follower_id_fkey FOREIGN KEY (follower_id) REFERENCES public.users(id) ON DELETE CASCADE;


--
-- Name: likes likes_post_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.likes
    ADD CONSTRAINT likes_post_id_fkey FOREIGN KEY (post_id) REFERENCES public.posts(id) ON DELETE CASCADE;


--
-- Name: likes likes_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.likes
    ADD CONSTRAINT likes_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;


--
-- Name: posts posts_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.posts
    ADD CONSTRAINT posts_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;


--
-- Name: practice_minutes practice_minutes_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.practice_minutes
    ADD CONSTRAINT practice_minutes_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;


--
-- Name: practice_state practice_state_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.practice_state
    ADD CONSTRAINT practice_state_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;


--
-- Name: repertoire repertoire_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.repertoire
    ADD CONSTRAINT repertoire_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;


--
-- Name: reports reports_reporter_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.reports
    ADD CONSTRAINT reports_reporter_id_fkey FOREIGN KEY (reporter_id) REFERENCES public.users(id) ON DELETE CASCADE;


--
-- Name: sessions sessions_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sessions
    ADD CONSTRAINT sessions_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;


--
-- Name: studio_comments studio_comments_studio_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_comments
    ADD CONSTRAINT studio_comments_studio_id_fkey FOREIGN KEY (studio_id) REFERENCES public.studios(id) ON DELETE CASCADE;


--
-- Name: studio_comments studio_comments_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_comments
    ADD CONSTRAINT studio_comments_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;


--
-- Name: studio_presence studio_presence_studio_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_presence
    ADD CONSTRAINT studio_presence_studio_id_fkey FOREIGN KEY (studio_id) REFERENCES public.studios(id) ON DELETE CASCADE;


--
-- Name: studio_presence studio_presence_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studio_presence
    ADD CONSTRAINT studio_presence_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;


--
-- Name: studios studios_owner_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.studios
    ADD CONSTRAINT studios_owner_id_fkey FOREIGN KEY (owner_id) REFERENCES public.users(id) ON DELETE CASCADE;


--
-- Name: user_blocks user_blocks_blocked_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.user_blocks
    ADD CONSTRAINT user_blocks_blocked_id_fkey FOREIGN KEY (blocked_id) REFERENCES public.users(id) ON DELETE CASCADE;


--
-- Name: user_blocks user_blocks_blocker_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.user_blocks
    ADD CONSTRAINT user_blocks_blocker_id_fkey FOREIGN KEY (blocker_id) REFERENCES public.users(id) ON DELETE CASCADE;


--
-- PostgreSQL database dump complete
--


