import { PlusOutlined } from "@ant-design/icons";
import { Button, Col, Row } from "antd";
import { useState } from "react";
import PageTitle from "../../components/PageTitle";
import { Permissions } from "../../constants/permissions";
import { useAuthStore } from "../../stores/authStore";
import { setPageTitle } from "../../utils/setPageTitle";
import DrawerForm from "./_DrawerForm";
import TableGrid from "./_TableGrid";

const title = "Discount & Promo";

const PromotionsPage = () => {
  // Seeing the list needs "View promotions"; adding, changing and deleting need "Manage promotions" (D-110)
  const canManage = useAuthStore((state) =>
    Boolean(state.user?.permissions?.includes(Permissions.promotions_manage)),
  );
  const [open, setOpen] = useState(false);
  const [editedItem, setEditedItem] = useState<any>(null);
  const [isEditing, setIsEditing] = useState(false);

  const showDrawer = () => {
    setOpen(true);
    setIsEditing(false);
    setEditedItem(null);
  };

  const onClose = () => {
    setOpen(false);
  };

  const onClickEdit = (record: any) => {
    setIsEditing(true);
    setEditedItem(record);
    setOpen(true);
  };

  const onSubmitSuccess = () => {
    setOpen(false);
    setIsEditing(false);
    setEditedItem(null);
  };

  return (
    <>
      {setPageTitle(title)}

      {open && (
        <DrawerForm
          onClose={onClose}
          open={open}
          isEditing={isEditing}
          editedItem={editedItem}
          onSubmitSuccess={onSubmitSuccess}
        />
      )}

      <PageTitle
        title={title}
        breadcrumbs={[
          {
            title: "Dashboard",
            href: "/",
          },
          {
            title: "Sales",
            href: "/sales",
          },
          {
            title,
          },
        ]}
        rightSection={
          canManage ? (
            <Button type="primary" icon={<PlusOutlined />} onClick={showDrawer}>
              Add Promotion
            </Button>
          ) : undefined
        }
      />

      <Row gutter={16}>
        <Col className="gutter-row" span={24}>
          <TableGrid onClickEdit={onClickEdit} canManage={canManage} />
        </Col>
      </Row>
    </>
  );
};

export default PromotionsPage;
