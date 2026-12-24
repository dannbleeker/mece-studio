import { showToast } from '@/components/toast/toastStore';
import { useEditorMessages } from '@/i18n/useEditorMessages';
import { copyToClipboard } from '@/services/download';

/**
 * Copy text, and say so when the browser refuses. A blocked clipboard used to
 * be silent, so the user pasted whatever they had copied before.
 */
export function useCopy(): (text: string) => void {
  const m = useEditorMessages();
  return (text) => {
    void copyToClipboard(text).then((copied) => {
      if (!copied) showToast('error', m.canvas.copyFailed);
    });
  };
}
