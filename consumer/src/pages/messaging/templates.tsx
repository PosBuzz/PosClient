import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button, Card, Form, Input, Modal, Popconfirm, Table } from "antd";
import { useState } from "react";
import { campaignsApi } from "../../api/campaigns-api";
import MessageBodyField from "../../components/messaging/MessageBodyField";
import PageTitle from "../../components/PageTitle";
import { Permissions } from "../../constants/permissions";
import { queryKeys, queryStaleTimeMap } from "../../constants/queryKeys";
import { useCan } from "../../hooks/useCan";
import { useMessageStore } from "../../stores/messageStore";
import type { MessageTemplate } from "../../types/campaigns.types";
import { getErrorMessage } from "../../utils/api-error";
import { setPageTitle } from "../../utils/setPageTitle";

/** Messaging → Templates: saved texts with variables. A campaign copies the text, so editing one never changes a running campaign. */
export default function Templates() {
  const queryClient = useQueryClient();
  const { messageApi } = useMessageStore();
  const canEdit = useCan(Permissions.messaging_templates);
  const [editing, setEditing] = useState<MessageTemplate | "new" | null>(null);
  const [name, setName] = useState("");
  const [body, setBody] = useState("");
  const [error, setError] = useState<string | null>(null);
  const list = useQuery({
    queryKey: [queryKeys.messageTemplates],
    queryFn: campaignsApi.templates,
    staleTime: queryStaleTimeMap[queryKeys.messageTemplates],
  });
  const refresh = () =>
    queryClient.invalidateQueries({ queryKey: [queryKeys.messageTemplates] });
  const save = useMutation({
    mutationFn: () =>
      editing && editing !== "new"
        ? campaignsApi.updateTemplate(editing.id, { name, body })
        : campaignsApi.createTemplate({ name, body }),
    onSuccess: () => {
      setEditing(null);
      refresh();
      messageApi?.success("Template saved");
    },
    onError: (e) =>
      setError(getErrorMessage(e, "Could not save the template.")),
  });
  const remove = useMutation({
    mutationFn: (id: number) => campaignsApi.removeTemplate(id),
    onSuccess: () => {
      refresh();
      messageApi?.success("Template deleted");
    },
    onError: (e) =>
      messageApi?.error(getErrorMessage(e, "Could not delete the template.")),
  });
  const open = (row: MessageTemplate | "new") => {
    setError(null);
    setName(row === "new" ? "" : row.name);
    setBody(row === "new" ? "" : row.body);
    setEditing(row);
  };

  return (
    <>
      {setPageTitle("Templates")}
      <PageTitle
        title="Templates"
        breadcrumbs={[
          { title: "Dashboard", href: "/" },
          { title: "Templates" },
        ]}
        rightSection={
          canEdit ? (
            <Button type="primary" onClick={() => open("new")}>
              New template
            </Button>
          ) : undefined
        }
      />
      <Card>
        {list.isError ? (
          <p role="alert">
            {getErrorMessage(list.error, "Could not load the templates.")}
          </p>
        ) : (
          <Table<MessageTemplate>
            size="small"
            rowKey="id"
            loading={list.isLoading}
            pagination={false}
            scroll={{ x: true }}
            dataSource={list.data ?? []}
            locale={{ emptyText: "No templates yet" }}
            columns={[
              { title: "Name", dataIndex: "name" },
              { title: "Text", dataIndex: "body", ellipsis: true },
              {
                title: "",
                key: "actions",
                render: (_: unknown, row) =>
                  canEdit ? (
                    <>
                      <Button type="link" onClick={() => open(row)}>
                        Edit
                      </Button>
                      <Popconfirm
                        title="Delete this template?"
                        onConfirm={() => remove.mutate(row.id)}
                      >
                        <Button type="link" danger>
                          Delete
                        </Button>
                      </Popconfirm>
                    </>
                  ) : null,
              },
            ]}
          />
        )}
      </Card>
      <Modal
        open={editing !== null}
        title={editing === "new" ? "New template" : "Edit template"}
        onCancel={() => setEditing(null)}
        onOk={() => save.mutate()}
        okText="Save"
        confirmLoading={save.isPending}
        okButtonProps={{ disabled: !name.trim() || !body.trim() }}
      >
        <Form layout="vertical">
          <Form.Item label="Name">
            <Input
              aria-label="Template name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              maxLength={100}
            />
          </Form.Item>
          <Form.Item label="Text">
            <MessageBodyField value={body} onChange={setBody} />
          </Form.Item>
        </Form>
        {error ? <p role="alert">{error}</p> : null}
      </Modal>
    </>
  );
}
