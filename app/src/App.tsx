// 앱 셸: 왼쪽 과목 목록 + 오른쪽 화면 (과목 → 회차 표, 회차 → 처리 중 또는 노트 리더). 아직 없는 화면은 메뉴에도 안 보인다 (P7)
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  errText,
  getJson,
  type Lecture,
  type Subject as SubjectT,
} from "@/lib/api";
import { Processing } from "@/screens/Processing";
import { Reader } from "@/screens/Reader";
import { Sidebar, SubjectNameForm, type Sel } from "@/screens/Sidebar";
import { Subject } from "@/screens/Subject";

/** 회차를 열면: 처리가 끝났으면 리더, 아니면 처리 중 화면 */
type Job = { lecture: Lecture; job: number; read: boolean };
const LAST = "lecnote.subject";

export default function App() {
  const [subjects, setSubjects] = useState<SubjectT[] | null>(null);
  const [lectures, setLectures] = useState<Lecture[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [sel, setSel] = useState<Sel | null>(() => {
    const v = localStorage.getItem(LAST);
    return v === "none" ? "none" : v ? Number(v) : null;
  });
  const [job, setJob] = useState<Job | null>(null);

  const load = () =>
    Promise.all([
      getJson<SubjectT[]>("/subjects"),
      getJson<Lecture[]>("/lectures"),
    ]).then(
      ([s, l]) => {
        setSubjects(s);
        setLectures(l);
        setError(null);
      },
      (e) => setError(errText(e)),
    );
  useEffect(() => {
    load();
  }, []);

  // 처리 중인 회차가 있으면 3초마다 목록 갱신 (로컬 호출이라 부담 없음)
  const busy = lectures.some(
    (l) => l.status === "processing" || l.status === "new",
  );
  useEffect(() => {
    if (!busy) return;
    const t = setInterval(load, 3000);
    return () => clearInterval(t);
  }, [busy]);

  const select = (s: Sel) => {
    setSel(s);
    setJob(null);
    localStorage.setItem(LAST, String(s));
  };

  const unassigned = lectures.filter((l) => l.subject_id == null).length;
  // 고른 과목이 지워졌거나 처음 열면 첫 과목
  const cur: Sel | null =
    sel === "none"
      ? unassigned
        ? "none"
        : (subjects?.[0]?.id ?? null)
      : subjects?.some((s) => s.id === sel)
        ? sel
        : (subjects?.[0]?.id ?? (unassigned ? "none" : null));
  const subject =
    typeof cur === "number"
      ? (subjects?.find((s) => s.id === cur) ?? null)
      : null;

  if (error && !subjects)
    return (
      <div className="flex h-dvh items-center justify-center gap-3">
        <p className="text-destructive">
          daemon에 연결하지 못했습니다. {error}
        </p>
        <Button variant="outline" size="sm" onClick={load}>
          다시 연결
        </Button>
      </div>
    );
  if (!subjects)
    return <p className="p-6 text-muted-foreground">불러오는 중입니다.</p>;

  return (
    <div className="flex h-dvh">
      {/* 리더는 읽기에 집중: 과목 목록을 접어 가운데 본문 폭을 확보한다 */}
      {!job?.read && (
        <Sidebar
          subjects={subjects}
          unassigned={unassigned}
          sel={cur}
          onSelect={select}
          onCreated={(s) => {
            load();
            select(s.id);
          }}
        />
      )}
      <main className="min-w-0 flex-1 overflow-auto">
        {job?.read ? (
          <Reader
            key={job.lecture.id}
            lecture={job.lecture.id}
            backLabel={subject?.name ?? "과목 없음"}
            onBack={() => setJob(null)}
          />
        ) : job ? (
          <Processing
            key={job.job}
            lecture={job.lecture}
            job={job.job}
            backLabel={subject?.name ?? "과목 없음"}
            onBack={() => setJob(null)}
            onRetry={(j) => setJob({ ...job, job: j })}
            onRead={() => {
              load();
              setJob({ ...job, read: true });
            }}
          />
        ) : cur == null ? (
          <div className="flex max-w-md flex-col gap-3 p-6 pt-16">
            <h1 className="text-xl font-semibold">첫 과목을 만드세요</h1>
            <p className="text-muted-foreground">
              과목마다 수업 회차를 모으고, 노트와 복습을 따로 관리합니다.
            </p>
            <SubjectNameForm
              autoFocus
              onCreated={(s) => {
                load();
                select(s.id);
              }}
            />
          </div>
        ) : (
          <Subject
            key={String(cur)}
            subject={subject}
            lectures={lectures.filter((l) =>
              subject ? l.subject_id === subject.id : l.subject_id == null,
            )}
            onOpen={(lecture, j) =>
              setJob({ lecture, job: j, read: lecture.status === "ready" })
            }
            onChanged={load}
          />
        )}
      </main>
    </div>
  );
}
