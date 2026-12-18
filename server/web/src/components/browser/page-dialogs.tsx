import { Upload } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { api } from '@/lib/api'
import { remote } from '@/lib/remote'

type PageDialog = { id: string; kind: string; message: string; defaultValue: string; tabTitle: string }
type Chooser = { id: string; multiple: boolean; tabTitle: string }

export function PageDialogs() {
  const [dialog, setDialog] = useState<PageDialog | null>(null)
  const [chooser, setChooser] = useState<Chooser | null>(null)
  const [text, setText] = useState('')
  const [uploading, setUploading] = useState(false)
  const fileRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    const offDialog = remote.on<PageDialog>('dialog', (d) => {
      setDialog(d)
      setText(d.defaultValue)
    })
    const offClosed = remote.on<{ id: string }>('dialog-closed', ({ id }) => {
      setDialog((d) => (d?.id === id ? null : d))
    })
    const offChooser = remote.on<Chooser>('filechooser', setChooser)
    return () => {
      offDialog()
      offClosed()
      offChooser()
    }
  }, [])

  const answer = (accept: boolean) => {
    if (dialog) remote.send({ t: 'dialog-answer', id: dialog.id, accept, text })
    setDialog(null)
  }

  const upload = async (files: FileList | null) => {
    if (!files?.length || !chooser) return
    const form = new FormData()
    for (const file of files) form.append('file', file)
    setUploading(true)
    try {
      await api(`/browser/filechooser/${chooser.id}`, { method: 'POST', body: form })
      setChooser(null)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Upload failed.')
    } finally {
      setUploading(false)
    }
  }

  return (
    <>
      <AlertDialog open={Boolean(dialog)} onOpenChange={(open) => !open && answer(false)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{dialog?.tabTitle || 'This page'} says</AlertDialogTitle>
            <AlertDialogDescription className="break-words whitespace-pre-wrap">{dialog?.message}</AlertDialogDescription>
          </AlertDialogHeader>
          {dialog?.kind === 'prompt' && (
            <Input autoFocus value={text} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && answer(true)} aria-label="Your answer" />
          )}
          <AlertDialogFooter>
            {dialog?.kind !== 'alert' && <AlertDialogCancel onClick={() => answer(false)}>Cancel</AlertDialogCancel>}
            <AlertDialogAction onClick={() => answer(true)}>OK</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <Dialog open={Boolean(chooser)} onOpenChange={(open) => !open && setChooser(null)}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Upload {chooser?.multiple ? 'files' : 'a file'}</DialogTitle>
            <DialogDescription>{chooser?.tabTitle || 'This page'} asked for {chooser?.multiple ? 'files' : 'a file'}. Choose from your computer to send to the remote browser.</DialogDescription>
          </DialogHeader>
          <input ref={fileRef} type="file" hidden multiple={chooser?.multiple} onChange={(e) => upload(e.target.files)} />
          <DialogFooter>
            <Button variant="outline" onClick={() => setChooser(null)}>Cancel</Button>
            <Button disabled={uploading} onClick={() => fileRef.current?.click()}>
              <Upload /> {uploading ? 'Uploading' : 'Choose files'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}
