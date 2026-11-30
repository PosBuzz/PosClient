import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useMessageStore } from "../../stores/messageStore";
import { getErrorMessage } from "../../utils/api-error";

/** A save or action: shows the success text or the server's error as a message and refreshes the named queries. */
export function useAction<T, R = unknown>(
  fn: (input: T) => Promise<R>,
  successText: string | ((result: R) => string),
  invalidate: string[] = [],
) {
  const { messageApi } = useMessageStore();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSuccess: (result) => {
      messageApi?.success(
        typeof successText === "function" ? successText(result) : successText,
      );
      invalidate.forEach((key) =>
        queryClient.invalidateQueries({ queryKey: [key] }),
      );
    },
    onError: (error) =>
      messageApi?.error(
        getErrorMessage(error, "The change could not be saved."),
      ),
  });
}
