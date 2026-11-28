// 퀴즈 탭: 과목의 퀴즈 목록(제목, 회차, 문항, 마지막 결과) + 풀기·삭제, 틀린 문항 다시 풀기. 퀴즈는 학습 대화에서 Claude가 만든다
import { useEffect, useState } from 'react'
import { Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { del, errText, getJson, type Question, type Quiz } from '@/lib/api'

/** 무엇을 풀지: 퀴즈 하나 또는 과목의 틀린 문항 */
export type QuizSource = { quiz: number; title: string } | { wrong: number; title: string; concept?: string }

const date = (t: number) => {
  const d = new Date(t * 1000)
  return `${String(d.getMonth() + 1).padStart(2, '0')}.${String(d.getDate()).padStart(2, '0')}`
}

export function Quizzes({ subjectId, onRun }: { subjectId: number; onRun: (s: QuizSource) => void }) {
  const [quizzes, setQuizzes] = useState<Quiz[] | null>(null)
  const [wrong, setWrong] = useState(0)
  /** 목록 오류(다시 불러오기)와 삭제 오류는 따로 */
  const [error, setError] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  /** 지울 퀴즈. 창이 닫히는 동안 제목이 비지 않게 open과 따로 둔다 */
  const [target, setTarget] = useState<Quiz | null>(null)
  const [deleting, setDeleting] = useState(false)
  const [busy, setBusy] = useState(false)

  const load = () => {
    getJson<Quiz[]>(`/quizzes?subject=${subjectId}`).then(
      (q) => {
        setQuizzes(q)
        setError(null)
      },
      (e) => setError(`퀴즈를 불러오지 못했습니다. ${errText(e)}`),
    )
    // 틀린 문항 수는 실패해도 목록은 보인다 (버튼만 숨김)
    getJson<Question[]>(`/quizzes/wrong?subject=${subjectId}`).then(
      (w) => setWrong(w.length),
      () => setWrong(0),
    )
  }
  useEffect(() => {
    load()
  }, [subjectId]) // eslint-disable-line react-hooks/exhaustive-deps

  const remove = () => {
    if (!target || busy) return
    setBusy(true)
    del(`/quizzes/${target.id}`)
      .then(
        () => {
          setDeleting(false)
          setActionError(null)
          load()
        },
        (e) => {
          setDeleting(false)
          setActionError(`퀴즈를 삭제하지 못했습니다. ${errText(e)}`)
        },
      )
      .finally(() => setBusy(false))
  }

  return (
    <div className="flex flex-col gap-2">
      <div className="flex h-8 items-center gap-3 border-b">
        <h2 className="flex-1 text-xs text-muted-foreground">
          {quizzes && (
            <>
              퀴즈 <span className="font-mono">{quizzes.length}</span>개
            </>
          )}
        </h2>
        {wrong > 0 && (
          <Button size="sm" variant="ghost" className="-mr-2" onClick={() => onRun({ wrong: subjectId, title: '틀린 문항' })}>
            틀린 문항 <span className="font-mono">{wrong}</span>개 다시 풀기
          </Button>
        )}
      </div>
      {error && (
        <p className="flex items-center gap-3 py-3 text-destructive">
          {error}
          <Button variant="ghost" size="sm" onClick={load}>
            다시 불러오기
          </Button>
        </p>
      )}
      {actionError && <p className="py-2 text-xs text-destructive">{actionError}</p>}
      {!quizzes && !error && <p className="py-3 text-muted-foreground">불러오는 중입니다.</p>}
      {quizzes?.length === 0 && <p className="py-3 text-muted-foreground">퀴즈가 없습니다. 학습 대화에서 "퀴즈 만들기"를 써 보세요.</p>}
      {!!quizzes?.length && (
        <Table>
          <TableHeader>
            <TableRow className="hover:bg-transparent">
              <TableHead>제목</TableHead>
              <TableHead className="w-14">회차</TableHead>
              <TableHead className="w-16 text-right">문항</TableHead>
              <TableHead className="w-28 text-right">맞힌 문항</TableHead>
              <TableHead className="w-16 text-right">만든 날</TableHead>
              <TableHead className="w-24" />
            </TableRow>
          </TableHeader>
          <TableBody>
            {quizzes.map((z) => (
              // 키보드는 "풀기" 버튼으로 (행에 Tab 정지를 또 두지 않음)
              <TableRow key={z.id} className="h-8 cursor-default" onClick={() => onRun({ quiz: z.id, title: z.title })}>
                <TableCell className="max-w-0 truncate font-medium" title={z.title}>
                  {z.title}
                </TableCell>
                <TableCell className="font-mono text-xs text-muted-foreground">{z.lecture_no != null ? String(z.lecture_no).padStart(2, '0') : '–'}</TableCell>
                <TableCell className="text-right font-mono text-xs text-muted-foreground">{z.questions}</TableCell>
                <TableCell className="text-right text-muted-foreground">
                  {/* 문항마다 가장 최근 풀이 기준. 일부만 풀었으면 푼 문항 수를 분모로 */}
                  {z.attempted === 0 ? (
                    '풀지 않음'
                  ) : (
                    <span title={`${z.questions}문항 중 ${z.attempted}개 풀었고, 최근 풀이에서 ${z.correct}개 맞음`}>
                      <span className="font-mono text-xs">
                        {z.correct}/{z.attempted}
                      </span>
                      {z.attempted < z.questions && <span className="text-xs"> 일부</span>}
                    </span>
                  )}
                </TableCell>
                <TableCell className="text-right font-mono text-xs text-muted-foreground">{date(z.created_at)}</TableCell>
                <TableCell className="text-right">
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={(e) => {
                      e.stopPropagation()
                      onRun({ quiz: z.id, title: z.title })
                    }}
                  >
                    풀기
                  </Button>
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        aria-label="퀴즈 삭제"
                        onClick={(e) => {
                          e.stopPropagation()
                          setTarget(z)
                          setDeleting(true)
                        }}
                      >
                        <Trash2 strokeWidth={1.75} />
                      </Button>
                    </TooltipTrigger>
                    <TooltipContent>퀴즈 삭제</TooltipContent>
                  </Tooltip>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}

      <Dialog open={deleting} onOpenChange={setDeleting}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{target?.title} 퀴즈를 삭제할까요?</DialogTitle>
            <DialogDescription>
              문항 <span className="font-mono">{target?.questions}</span>개와 풀이 기록이 함께 지워집니다.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDeleting(false)}>
              취소
            </Button>
            <Button variant="destructive" disabled={busy} onClick={remove}>
              퀴즈 삭제
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
