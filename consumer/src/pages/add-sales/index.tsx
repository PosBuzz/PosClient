import { BatchSelect } from "../../components/BatchSelect";
import { toSalePayloadItems } from "../../utils/sale-payload.utils";
import { formatCurrency } from "../../utils/formatters";
import {
  CalculatorOutlined,
  DeleteOutlined,
  EnvironmentOutlined,
  PlusOutlined,
  SwapOutlined,
} from "@ant-design/icons";
import { TagOutlined } from "@ant-design/icons";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Button,
  Checkbox,
  Col,
  Divider,
  Drawer,
  FloatButton,
  Form,
  Input,
  List,
  Radio,
  Row,
  Select,
  Space,
  Table,
  Tag,
  Typography,
} from "antd";
import InputNumber from "../../components/NumberInput";
import QuantityInput from "../../components/QuantityInput";
import { useCallback, useEffect, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { post } from "../../api/crud-api";
import { endpoints } from "../../api/endpoints";
import { salesApi } from "../../api/sales-api";
import CustomerModal from "../../components/CustomerModal";
import { Money } from "../../components/Currency";
import PageTitle from "../../components/PageTitle";
import { queryKeys } from "../../constants/queryKeys";
import { invalidateSalesReports } from "../../utils/invalidate-sales-reports";
import { useAuthStore } from "../../stores/authStore";
import { useMessageStore } from "../../stores/messageStore";
import { useModalStore } from "../../stores/modalStore";
import {
  DiscountType,
  PaymentMethod,
  PaymentStatus,
  PriceType,
  ProductVariantForSale,
  SaleFormData,
  SaleItem,
  SalePayment,
} from "../../types/sale.types";
import { Promotion } from "../../types/promotion.types";
import { setPageTitle } from "../../utils/setPageTitle";
import {
  calculateTaxAndTotal,
  getVariantPriceForSale as getVariantPriceForSaleByType,
  removeSaleItem,
  updateSaleItemQuantity,
  updateSaleItemSpecialDiscount,
  upsertVariantInSaleItems as upsertSaleItemVariant,
} from "../../utils/sale-item.utils";
import { calculateSaleTotals } from "../../utils/calculate-totals.utils";
import { useBarcodeScanner } from "../../hooks/useBarcodeScanner";
import { useSaleManager } from "../../hooks/useSaleManager";
import { usePromotionManager } from "../../hooks/usePromotionManager";
import {
  getPaymentProviderOptions,
  getPaymentProviderPlaceholder,
  PAYMENT_METHODS_REQUIRING_PROVIDER,
  paymentMethodRequiresProvider,
} from "../../utils/payment-provider.utils";
import { blankIfZero, round2 } from "../../utils/number";
import { getProductVariantSearchLabel } from "../../utils/product-search.utils";
import { getErrorMessage } from "../../utils/api-error";

const { Option } = Select;
const { Text } = Typography;

const NewSale = () => {
  const [form] = Form.useForm();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const queryClient = useQueryClient();
  const { user } = useAuthStore();
  const { messageApi } = useMessageStore();
  const { modal } = useModalStore();

  // Get quotation_id from URL if converting from quotation
  const quotationId = searchParams.get("quotation_id");

  // Watch form values for real-time calculations
  const averageDiscountAmount =
    Form.useWatch("average_discount_amount", form) || 0;
  const shippingCost = Form.useWatch("shipping_cost", form) || 0;

  const {
    selectedItems,
    setSelectedItems,
    customers,
    setCustomers,
    setCustomerSearch,
    servedByUsers,
    filteredVariants,
    setProductSearch,
    selectedBranch,
    setSelectedBranch,
    selectedCustomer,
    setSelectedCustomer,
    selectedServedByUser,
    setSelectedServedByUser,
    customerModalOpen,
    setCustomerModalOpen,
    priceType,
    setPriceType,
    averageDiscountType,
    setAverageDiscountType,
    loading,
    setLoading,
    salePayments,
    setSalePayments,
    userBranches,
    productsForSaleQuery,
    activePromotionsQuery,
    handleBranchChange,
  } = useSaleManager({ form, user });

  const [isOnlineOrder, setIsOnlineOrder] = useState(false);
  const [isDeliveryLater, setIsDeliveryLater] = useState(false);
  // A shop with the Online Store sells online orders from its Online branch only (the server refuses others)
  const onlineBranch = userBranches.find((branch) => branch.is_online);
  const branchBeforeOnline = useRef<number | null>(null);
  const [specialDiscountModes, setSpecialDiscountModes] = useState<
    Record<number, "overall" | "quantity">
  >({});
  const isHydratingFromQuotationRef = useRef(false);

  const upsertFn = (
    items: SaleItem[],
    variant: ProductVariantForSale,
    qty: number,
  ) =>
    upsertSaleItemVariant({
      sourceItems: items,
      variant,
      quantityToAdd: qty,
      priceType,
      specialDiscountPerQuantity:
        specialDiscountModes[variant.id] === "quantity",
    });

  const getVariantPriceFn = (variant: ProductVariantForSale) =>
    getVariantPriceForSaleByType(variant, priceType);

  const {
    appliedPromotions,
    setAppliedPromotions,
    applyingPromotionId,
    promotionEligibilityMap,
    promotionDrawerOpen,
    setPromotionDrawerOpen,
    evaluatePromotionForItems,
    removeAppliedPromotion,
    clearAppliedPromotions,
    applyPromotion: applyPromotionToCurrentSale,
  } = usePromotionManager({
    selectedItems,
    selectedBranch,
    selectedCustomer,
    filteredVariants,
    activePromotionsQuery,
    setSelectedItems,
    upsertFn,
    getVariantPriceFn,
    messageApi: messageApi || null,
    shouldSkipAutoApply: () => isHydratingFromQuotationRef.current,
  });

  // Load quotation data if converting from quotation
  const quotationQuery = useQuery({
    queryKey: [queryKeys.quotation, parseInt(quotationId || "0")],
    queryFn: () => salesApi.getQuotation(parseInt(quotationId!)),
    enabled: !!quotationId,
    staleTime: 0, // Don't cache, always fetch fresh
  });

  // Check if quotation is already converted and redirect if so
  useEffect(() => {
    if (quotationQuery.data && quotationQuery.data.converted_to_sale_id) {
      messageApi?.error("This quotation has already been converted to a sale");
      navigate(`/quotations/view/${quotationQuery.data.id}`);
    }
  }, [quotationQuery.data, navigate, messageApi]);

  // Pre-fill form from quotation data
  useEffect(() => {
    if (quotationQuery.data && productsForSaleQuery.data) {
      isHydratingFromQuotationRef.current = true;
      const quotation = quotationQuery.data;

      // Set branch
      setSelectedBranch(quotation.branch_id);

      // Set customer
      if (quotation.customer_id) {
        const customer = customers.find((c) => c.id === quotation.customer_id);
        if (customer) {
          setSelectedCustomer(customer);
        }
      }

      if (quotation.served_by_id) {
        const servedByUser =
          quotation.served_by ||
          servedByUsers.find((user) => user.id === quotation.served_by_id);
        if (servedByUser) {
          setSelectedServedByUser(servedByUser);
        }
      } else {
        setSelectedServedByUser(null);
      }

      // Set price type
      setPriceType(quotation.price_type as PriceType);

      // Pre-fill items from quotation first to calculate actual average discount
      const quotationItems: SaleItem[] =
        quotation.items?.map((item: any) => {
          const currentVariant = productsForSaleQuery.data?.find(
            (variant) => variant.id === item.variant_id,
          );

          const regularPrice = Number(
            currentVariant?.regular_price ?? item.variant?.regular_price ?? 0,
          );
          const wholesalePriceValue =
            currentVariant?.wholesale_price ?? item.variant?.wholesale_price;
          const wholesalePrice =
            wholesalePriceValue !== undefined && wholesalePriceValue !== null
              ? Number(wholesalePriceValue)
              : undefined;

          // During quotation conversion, use the current variant price
          // instead of the historical discounted sale_items.unit_price.
          const baseUnitPrice =
            quotation.price_type === PriceType.WHOLESALE
              ? wholesalePrice || regularPrice
              : regularPrice;

          const quantity = Number(item.quantity || 0);
          // The sale-products list is capped, so the variant may be missing; the
          // quotation's own product still carries the tax rate.
          const taxPercentage = Number(
            currentVariant?.tax_percentage ?? item.variant?.product?.tax ?? 0,
          );
          const taxMethod = String(
            currentVariant?.tax_method ||
              item.variant?.product?.tax_method ||
              "EXCLUSIVE",
          ).toUpperCase();
          const {
            tax_amount: recalculatedTaxAmount,
            line_total: recalculatedLineTotal,
          } = calculateTaxAndTotal(
            Number(baseUnitPrice) || 0,
            quantity,
            taxPercentage,
            taxMethod,
          );

          return {
            variant_id: item.variant_id,
            variant_name: item.variant?.name || "",
            variant_sku: item.variant?.sku || "",
            quantity,
            unit_price: Number(baseUnitPrice) || 0,
            average_discount_amount: Number(item.average_discount_amount) || 0,
            special_discount_amount: Number(item.special_discount_amount) || 0,
            promotion_discount_amount:
              Number(item.promotion_discount_amount) || 0,
            applied_promotion_id: item.applied_promotion_id || undefined,
            tax_amount: Number(recalculatedTaxAmount) || 0,
            line_total: Number(recalculatedLineTotal) || 0,
            product_name: item.variant?.product?.name || "",
            regular_price: regularPrice,
            wholesale_price: wholesalePrice,
            image: item.variant?.image,
            unit_name: item.variant?.sale_unit?.name || "",
            tax_percentage: taxPercentage,
            tax_method: taxMethod,
          };
        }) || [];

      // Calculate actual average discount from items only (not total discount)
      const totalAverageDiscount = quotationItems.reduce(
        (sum, item) => sum + Number(item.average_discount_amount || 0),
        0,
      );
      const rawBaseSubtotal = quotationItems.reduce(
        (sum, item) =>
          sum + Number(item.unit_price) * Number(item.quantity || 0),
        0,
      );

      const averageDiscountValue =
        quotation.discount_type === "percentage" && rawBaseSubtotal > 0
          ? (totalAverageDiscount / rawBaseSubtotal) * 100
          : totalAverageDiscount;

      // Set form values
      form.setFieldsValue({
        branch_id: quotation.branch_id,
        customer_id: quotation.customer_id,
        customer_name: quotation.customer_name,
        customer_phone: quotation.customer_phone,
        customer_email: quotation.customer_email,
        served_by_id: quotation.served_by_id,
        average_discount_amount: averageDiscountValue,
        shipping_cost: quotation.shipping_cost,
        notes: quotation.notes,
      });

      setAverageDiscountType(
        (quotation.discount_type as DiscountType) || DiscountType.FLAT,
      );

      const appliedPromotionIds = Array.from(
        new Set(
          quotation.items
            ?.map((item: any) => Number(item.applied_promotion_id || 0))
            .filter((id: number) => id > 0) || [],
        ),
      );

      if (appliedPromotionIds.length > 0 && activePromotionsQuery.data) {
        const restoredPromotions = activePromotionsQuery.data.filter(
          (promotion) => appliedPromotionIds.includes(promotion.id),
        );

        const missingPromotionIds = appliedPromotionIds.filter(
          (id) => !restoredPromotions.some((promotion) => promotion.id === id),
        );

        const fallbackPromotions = missingPromotionIds
          .map((id) => {
            const sourceItem = quotation.items?.find(
              (item: any) => Number(item.applied_promotion_id) === id,
            );
            const sourcePromotion = sourceItem?.applied_promotion as any;
            if (!sourcePromotion) {
              return null;
            }

            return {
              id: Number(sourcePromotion.id),
              name: sourcePromotion.name || `Promotion #${id}`,
              description: sourcePromotion.description || "",
              scope: sourcePromotion.scope || "SINGLE_PRODUCT",
              discount_type: sourcePromotion.discount_type || "percentage",
              discount_value: Number(sourcePromotion.discount_value || 0),
              start_date:
                sourcePromotion.start_date || new Date(0).toISOString(),
              end_date: sourcePromotion.end_date || undefined,
              is_active: true,
              min_purchase: Number(sourcePromotion.min_purchase || 0),
              min_quantity: Number(sourcePromotion.min_quantity || 1),
              usage_limit: sourcePromotion.usage_limit,
              cap_quantity: sourcePromotion.cap_quantity,
              max_discount_amount: sourcePromotion.max_discount_amount,
              cap_discount_amount: sourcePromotion.cap_discount_amount,
              member_only: Boolean(sourcePromotion.member_only),
              limit_per_customer: Boolean(sourcePromotion.limit_per_customer),
              customer_usage_limit: sourcePromotion.customer_usage_limit,
              customer_usage_daily_reset: Boolean(
                sourcePromotion.customer_usage_daily_reset,
              ),
              auto_apply: false,
              branch_specific: false,
              branch_ids: [],
              variant_ids: [],
              brand_id: sourcePromotion.brand_id,
              products: [],
              branches: [],
              sales_count: 0,
              total_discount_given: 0,
              total_discounted_sales: 0,
            };
          })
          .filter(Boolean) as Promotion[];

        setAppliedPromotions([...restoredPromotions, ...fallbackPromotions]);
      } else {
        setAppliedPromotions([]);
      }

      setSelectedItems(quotationItems);
      setTimeout(() => {
        isHydratingFromQuotationRef.current = false;
      }, 0);
    }
  }, [
    quotationQuery.data,
    productsForSaleQuery.data,
    activePromotionsQuery.data,
    customers,
    servedByUsers,
    form,
    messageApi,
  ]);

  const addToSale = (variant: ProductVariantForSale) => {
    setSelectedItems((items) => upsertFn(items, variant, 1));
  };

  // Handle barcode scanning
  const handleBarcodeScann = useCallback(
    async (barcode: string) => {
      if (!selectedBranch || !barcode.trim()) {
        return;
      }

      try {
        const product = await salesApi.getProductByBarcode(
          selectedBranch,
          barcode.trim(),
        );
        if (product) {
          addToSale(product);
          messageApi?.success(
            `Added ${product.product_name} - ${product.name} to sale`,
          );
        } else {
          messageApi?.error(`Product not found for barcode: ${barcode}`);
        }
      } catch (error: any) {
        console.error("Error scanning barcode:", error);
        messageApi?.error(getErrorMessage(error, "Failed to scan barcode"));
      }
    },
    [addToSale, messageApi, selectedBranch],
  );

  useBarcodeScanner({
    selectedBranch,
    onBarcodeScanned: handleBarcodeScann,
    onSubmit: () => form.submit(),
  });

  const setOnlineOrder = (checked: boolean) => {
    setIsOnlineOrder(checked);
    // An online order is never a delivery-later sale: the other box is hidden
    // and cleared (the server refuses both)
    if (checked) {
      setIsDeliveryLater(false);
    }
    form.setFieldsValue({
      is_online_order: checked,
      ...(checked ? { is_delivery_later: false } : {}),
    });
  };

  // Changing branch empties the cart, since stock and batches are per branch
  const moveToBranch = (branchId: number) => {
    handleBranchChange(branchId);
    clearAppliedPromotions();
  };

  const onOnlineOrderChange = (checked: boolean) => {
    if (!onlineBranch) {
      setOnlineOrder(checked);
      return;
    }
    if (!checked) {
      setOnlineOrder(false);
      // Back to the counter's branch, unless products were already picked from Online stock
      if (branchBeforeOnline.current && !selectedItems.length) {
        moveToBranch(branchBeforeOnline.current);
      }
      branchBeforeOnline.current = null;
      return;
    }
    if (selectedBranch === onlineBranch.id) {
      setOnlineOrder(true);
      return;
    }
    const switchBranch = () => {
      branchBeforeOnline.current = selectedBranch;
      moveToBranch(onlineBranch.id);
      setOnlineOrder(true);
    };
    if (!selectedItems.length) {
      switchBranch();
      return;
    }
    form.setFieldsValue({ is_online_order: false });
    modal?.confirm({
      title: `Switch to ${onlineBranch.name}?`,
      content: `Online orders are sold from ${onlineBranch.name}. The products already added will be removed, so add them again from its stock.`,
      okText: "Switch branch",
      onOk: switchBranch,
    });
  };

  const updateItemQuantity = (variantId: number, quantity: number) => {
    if (quantity <= 0) {
      removeItem(variantId);
      return;
    }

    setSelectedItems((items) => {
      const currentItem = items.find((item) => item.variant_id === variantId);
      const perQuantity =
        specialDiscountModes[variantId] === "quantity" && currentItem
          ? (Number(currentItem.special_discount_amount) || 0) /
            Math.max(1, Number(currentItem.quantity) || 1)
          : undefined;
      return updateSaleItemQuantity({
        sourceItems: items,
        variantId,
        quantity,
        variants: productsForSaleQuery.data || [],
      }).map((item) =>
        item.variant_id === variantId && perQuantity !== undefined
          ? { ...item, special_discount_amount: perQuantity * quantity }
          : item,
      );
    });
  };

  const updateItemBatch = (
    variantId: number,
    batch: { id: number; batch_number: string } | null,
  ) => {
    setSelectedItems((items) =>
      items.map((item) =>
        item.variant_id === variantId
          ? {
              ...item,
              batch_id: batch?.id,
              batch_number: batch?.batch_number,
            }
          : item,
      ),
    );
  };

  const removeItem = (variantId: number) => {
    setSelectedItems((items) => removeSaleItem(items, variantId));
  };

  const updateItemSpecialDiscount = (variantId: number, discount: number) => {
    setSelectedItems((items) =>
      updateSaleItemSpecialDiscount(
        items,
        variantId,
        specialDiscountModes[variantId] === "quantity"
          ? discount *
              (items.find((item) => item.variant_id === variantId)?.quantity ||
                0)
          : discount,
      ),
    );
  };

  const calculateTotals = () => {
    return calculateSaleTotals({
      selectedItems,
      averageDiscountAmount,
      averageDiscountType,
      shippingCost,
      appliedPromotions,
      evaluatePromotionFn: evaluatePromotionForItems,
    });
  };

  const onFinish = async (values: any) => {
    if (selectedItems.length === 0) {
      messageApi?.error("Please add at least one item to the sale");
      return;
    }

    const totals = calculateTotals();

    // Zero-amount rows are dropped. No payment at all is allowed: the sale is
    // recorded as fully unpaid (DUE) and collected later from Due Payments.
    const effectivePayments = salePayments.filter(
      (payment) => Number(payment.amount) > 0,
    );

    for (const payment of effectivePayments) {
      if (
        PAYMENT_METHODS_REQUIRING_PROVIDER.includes(payment.payment_method) &&
        !payment.payment_type
      ) {
        messageApi?.error(
          `${payment.payment_method} payment must have a payment type selected`,
        );
        return;
      }
    }
    const totalPaymentAmount = effectivePayments.reduce(
      (sum, payment) => sum + (Number(payment.amount) || 0),
      0,
    );

    // Determine payment status — check "nothing paid" first, otherwise a fully
    // unpaid sale would be recorded as PARTIAL
    let paymentStatus = PaymentStatus.PAID;
    if (totalPaymentAmount === 0) {
      paymentStatus = PaymentStatus.DUE;
    } else if (totalPaymentAmount < totals.total) {
      paymentStatus = PaymentStatus.PARTIAL;
    }

    const saleData: SaleFormData = {
      ...values,
      // A blank box means 0; the API always gets a number
      average_discount_amount: Number(values.average_discount_amount) || 0,
      customer_id: selectedCustomer?.id,
      customer_name: selectedCustomer?.name || values.customer_name,
      customer_phone: selectedCustomer?.phone || values.customer_phone,
      customer_email: selectedCustomer?.email || values.customer_email,
      served_by_id: selectedServedByUser?.id || values.served_by_id,
      items: toSalePayloadItems(totals.discountedItems),
      price_type: priceType,
      discount_amount: totals.finalDiscount,
      applied_promotion_id: undefined,
      shipping_cost: totals.shippingCost,
      payment_status: paymentStatus,
      received_amount: totalPaymentAmount,
      payments: effectivePayments,
      quotation_id: quotationId ? parseInt(quotationId) : undefined,
      is_online_order: isOnlineOrder,
      online_order_status: isOnlineOrder ? "PENDING" : undefined,
      is_delivery_later: isDeliveryLater,
    };

    try {
      setLoading(true);
      const createdSale = await salesApi.createSale(saleData);

      // Invalidate all relevant caches after sales operation
      queryClient.invalidateQueries({ queryKey: [queryKeys.batches] });
      queryClient.invalidateQueries({ queryKey: [queryKeys.batch] });
      queryClient.invalidateQueries({ queryKey: [queryKeys.inventorySummary] });
      queryClient.invalidateQueries({ queryKey: [queryKeys.lowStockItems] });
      queryClient.invalidateQueries({ queryKey: [queryKeys.stockByVariant] });
      queryClient.invalidateQueries({ queryKey: [queryKeys.variantStock] });
      queryClient.invalidateQueries({ queryKey: [queryKeys.movementHistory] });
      queryClient.invalidateQueries({ queryKey: [queryKeys.expiringBatches] });
      queryClient.invalidateQueries({ queryKey: [queryKeys.products] });
      queryClient.invalidateQueries({ queryKey: [queryKeys.product] });
      queryClient.invalidateQueries({ queryKey: [queryKeys.productVariants] });
      queryClient.invalidateQueries({
        queryKey: [queryKeys.productsForInventory],
      });
      queryClient.invalidateQueries({ queryKey: [queryKeys.productsForSale] });
      queryClient.invalidateQueries({ queryKey: [queryKeys.promotions] });
      invalidateSalesReports(queryClient);
      if (paymentStatus === PaymentStatus.PARTIAL) {
        queryClient.invalidateQueries({
          queryKey: [queryKeys.partialPayments],
        });
      }

      messageApi?.success("Sale created successfully!");
      navigate(`/sales/view/${createdSale.id}`);
    } catch (error: any) {
      console.error("Error creating sale:", error);
      messageApi?.error(getErrorMessage(error, "Failed to create sale"));
    } finally {
      setLoading(false);
    }
  };

  // Update default payment amount when totals change
  useEffect(() => {
    const totals = calculateTotals();
    if (
      salePayments.length === 1 &&
      salePayments[0].payment_method === PaymentMethod.CASH
    ) {
      const currentTotalPaid = salePayments.reduce(
        (sum, p) => sum + (Number(p.amount) || 0),
        0,
      );
      if (currentTotalPaid !== totals.total) {
        setSalePayments([
          {
            ...salePayments[0],
            amount: totals.total,
          },
        ]);
      }
    }
  }, [
    selectedItems,
    averageDiscountAmount,
    shippingCost,
    averageDiscountType,
    appliedPromotions,
  ]);

  const totals = calculateTotals();
  const totalPaidAmount = salePayments.reduce(
    (sum, payment) => sum + Number(payment.amount || 0),
    0,
  );
  const dueAmount = Math.max(0, Number(totals.total || 0) - totalPaidAmount);
  const changeAmount = Math.max(0, totalPaidAmount - Number(totals.total || 0));
  const effectiveAppliedPromotions = appliedPromotions.filter((promotion) =>
    Object.values(totals.discountBreakdownByVariant || {}).some(
      (breakdown) => breakdown.appliedPromotionId === promotion.id,
    ),
  );

  const saleItemColumns = [
    {
      title: "Product",
      key: "product",
      render: (record: SaleItem) => (
        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          {record.image && (
            <img
              src={record.image}
              alt={record.variant_name}
              style={{
                width: 40,
                height: 40,
                objectFit: "cover",
                borderRadius: 4,
              }}
            />
          )}
          <div>
            <div style={{ fontWeight: 500 }}>{record.product_name}</div>
            <Text type="secondary" style={{ fontSize: 12 }}>
              {record.variant_name}
            </Text>
            {record.variant_sku && (
              <div>
                <Text type="secondary" style={{ fontSize: 11 }}>
                  SKU: {record.variant_sku}
                </Text>
              </div>
            )}
          </div>
        </div>
      ),
    },
    {
      title: "Price",
      dataIndex: "unit_price",
      key: "unit_price",
      render: (price: number) => <Money value={price} />,
    },
    {
      title: "Quantity",
      key: "quantity",
      render: (record: SaleItem) => (
        <div>
          <QuantityInput
            decimals={record.unit_allows_decimals}
            value={record.quantity}
            name={record.product_name}
            onChange={(quantity) =>
              updateItemQuantity(record.variant_id, quantity)
            }
          />
          <div style={{ fontSize: 11, color: "#666" }}>{record.unit_name}</div>
        </div>
      ),
    },
    {
      title: "Batch",
      key: "batch",
      width: 190,
      render: (record: SaleItem) => (
        <BatchSelect
          variantId={record.variant_id}
          branchId={selectedBranch ?? undefined}
          value={record.batch_id}
          onChange={(batch) => updateItemBatch(record.variant_id, batch)}
        />
      ),
    },
    {
      title: "Tax",
      key: "tax",
      render: (record: SaleItem) => {
        const variant = productsForSaleQuery.data?.find(
          (v) => v.id === record.variant_id,
        );
        const taxMethod = (
          record.tax_method ||
          variant?.tax_method ||
          "EXCLUSIVE"
        )
          .toString()
          .toUpperCase();
        const taxLabel = taxMethod === "INCLUSIVE" ? "Inc" : "Exc";
        return <Money value={record.tax_amount} suffix={` (${taxLabel})`} />;
      },
    },
    {
      title: "Avg Disc",
      key: "average_discount",
      render: (record: SaleItem) => {
        const avgDiscount =
          totals.discountBreakdownByVariant?.[record.variant_id]?.average || 0;
        return <Money value={avgDiscount} negative />;
      },
    },
    {
      title: "Promo Disc",
      key: "promotion_discount",
      render: (record: SaleItem) => {
        const promoDiscount =
          totals.discountBreakdownByVariant?.[record.variant_id]?.promotion ||
          0;
        const promoName =
          totals.discountBreakdownByVariant?.[record.variant_id]
            ?.appliedPromotionName;
        const promoId =
          totals.discountBreakdownByVariant?.[record.variant_id]
            ?.appliedPromotionId;

        return (
          <Space size={4} wrap>
            <Money value={promoDiscount} negative />
            {promoName && promoId ? (
              <Tag
                color="processing"
                closable
                onClose={(e) => {
                  e.preventDefault();
                  removeAppliedPromotion(promoId);
                }}
              >
                {promoName}
              </Tag>
            ) : null}
          </Space>
        );
      },
    },
    {
      title: "Special Disc",
      key: "special_discount",
      render: (record: SaleItem) => {
        const totalDiscount = Number(record.special_discount_amount) || 0;
        const mode = specialDiscountModes[record.variant_id] || "overall";
        const value = blankIfZero(
          round2(
            mode === "quantity"
              ? totalDiscount / Math.max(1, Number(record.quantity) || 1)
              : totalDiscount,
          ),
        );
        return (
          <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
            <Radio.Group
              size="small"
              optionType="button"
              buttonStyle="solid"
              value={mode}
              onChange={(event) =>
                setSpecialDiscountModes((modes) => ({
                  ...modes,
                  [record.variant_id]: event.target.value,
                }))
              }
              options={[
                { label: "Overall", value: "overall" },
                { label: "Per qty", value: "quantity" },
              ]}
            />
            <InputNumber
              min={0}
              precision={2}
              value={value}
              onChange={(nextValue) =>
                updateItemSpecialDiscount(
                  record.variant_id,
                  Number(nextValue) || 0,
                )
              }
              style={{ width: 100 }}
              size="small"
            />
            <Money value={totalDiscount} negative />
          </div>
        );
      },
    },
    {
      title: "Total",
      key: "line_total",
      render: (record: SaleItem) => {
        const rowDiscount =
          totals.discountBreakdownByVariant?.[record.variant_id]?.total || 0;
        const netLineTotal =
          (Number(record.line_total) || 0) - (Number(rowDiscount) || 0);
        return <Money value={netLineTotal} />;
      },
    },
    {
      title: "Action",
      key: "action",
      render: (record: SaleItem) => (
        <Button
          type="text"
          danger
          icon={<DeleteOutlined />}
          onClick={() => removeItem(record.variant_id)}
        />
      ),
    },
  ];

  return (
    <div>
      {setPageTitle("New Sale")}
      <PageTitle
        title="New Sale"
        breadcrumbs={[
          { title: "Home", href: "/" },
          { title: "Sales", href: "/sales" },
          { title: "New Sale" },
        ]}
      />

      <CustomerModal
        open={customerModalOpen}
        onClose={() => setCustomerModalOpen(false)}
        onCreateCustomer={async (customer) => {
          try {
            const newCustomer = await post(endpoints.createCustomer, customer);
            setSelectedCustomer(newCustomer);
            setCustomers([...customers, newCustomer]);
            form.setFieldsValue({ customer_id: newCustomer.id });

            // Invalidate customers cache
            queryClient.invalidateQueries({
              queryKey: [queryKeys.customers],
            });

            messageApi?.success("Customer created successfully");
          } catch (error) {
            console.error("Error creating customer:", error);
            messageApi?.error(
              getErrorMessage(error, "Failed to create customer"),
            );
          }
        }}
      />

      <Drawer
        title="Available Promotions"
        open={promotionDrawerOpen}
        onClose={() => setPromotionDrawerOpen(false)}
        width={460}
      >
        <List
          loading={activePromotionsQuery.isLoading}
          locale={{ emptyText: "No active promotions found" }}
          dataSource={activePromotionsQuery.data || []}
          renderItem={(promotion) => {
            const eligibility = promotionEligibilityMap[promotion.id];
            const isAvailableNow = Boolean(eligibility?.is_eligible);

            const isAlreadyApplied = appliedPromotions.some(
              (item) => item.id === promotion.id,
            );

            return (
              <List.Item
                actions={[
                  <Button
                    key={`apply-${promotion.id}`}
                    type={isAlreadyApplied ? "default" : "primary"}
                    size="small"
                    loading={applyingPromotionId === promotion.id}
                    onClick={() => {
                      if (isAlreadyApplied) {
                        removeAppliedPromotion(promotion.id);
                        return;
                      }
                      applyPromotionToCurrentSale(promotion);
                    }}
                  >
                    {isAlreadyApplied ? "Remove" : "Apply"}
                  </Button>,
                ]}
              >
                <List.Item.Meta
                  title={
                    <Space>
                      <span>{promotion.name}</span>
                      <Tag
                        color={
                          promotion.scope === "BRAND"
                            ? "blue"
                            : promotion.scope === "BUNDLE"
                              ? "purple"
                              : "lime"
                        }
                      >
                        {promotion.scope}
                      </Tag>
                      {isAvailableNow ? (
                        <Tag color="success">Available</Tag>
                      ) : null}
                    </Space>
                  }
                  description={
                    <Space direction="vertical" size={2}>
                      <Text type="secondary" style={{ fontSize: 12 }}>
                        {promotion.discount_type === "percentage"
                          ? `${promotion.discount_value}% discount`
                          : `${formatCurrency(
                              Number(promotion.discount_value),
                            )} discount`}
                      </Text>
                      {promotion.description ? (
                        <Text type="secondary" style={{ fontSize: 12 }}>
                          {promotion.description}
                        </Text>
                      ) : null}
                      {selectedItems.length > 0 &&
                      eligibility &&
                      !eligibility.is_eligible ? (
                        <Text type="secondary" style={{ fontSize: 12 }}>
                          {eligibility.reason ||
                            "Not eligible for current cart"}
                        </Text>
                      ) : null}
                    </Space>
                  }
                />
              </List.Item>
            );
          }}
        />
      </Drawer>

      <Form form={form} onFinish={onFinish} layout="vertical">
        <div style={{ borderRadius: 8, marginBottom: 16 }}>
          <Row gutter={16}>
            <Col span={6}>
              <Form.Item
                label="Branch"
                name="branch_id"
                rules={[{ required: true, message: "Please select a branch" }]}
              >
                <Select
                  placeholder="Select branch"
                  onChange={handleBranchChange}
                  loading={loading}
                  disabled={isOnlineOrder && !!onlineBranch}
                >
                  {userBranches.map((branch) => (
                    <Option key={branch.id} value={branch.id}>
                      {branch.name}
                    </Option>
                  ))}
                </Select>
              </Form.Item>
            </Col>
            <Col span={8}>
              <Form.Item label="Customer" name="customer_id">
                <div style={{ display: "flex", gap: 8 }}>
                  <Select
                    placeholder="Select customer"
                    showSearch
                    allowClear
                    filterOption={false}
                    onSearch={setCustomerSearch}
                    onClear={() => setCustomerSearch("")}
                    value={selectedCustomer?.id}
                    onChange={(value) => {
                      const customer = customers.find((c) => c.id === value);
                      setSelectedCustomer(customer || null);
                      form.setFieldsValue({ customer_id: value });
                    }}
                    style={{ flex: 1 }}
                    options={customers.map((customer) => ({
                      value: customer.id,
                      label: `${customer.name}${customer.phone ? ` (${customer.phone})` : ""}`,
                    }))}
                  />
                  <Button
                    icon={<PlusOutlined />}
                    onClick={() => setCustomerModalOpen(true)}
                    title="Add new customer"
                  />
                </div>
              </Form.Item>
            </Col>
            <Col span={4}>
              <Form.Item label="Served By" name="served_by_id">
                <div style={{ display: "flex", gap: 8 }}>
                  <Select
                    placeholder="Select Staff"
                    showSearch
                    allowClear
                    optionFilterProp="children"
                    value={selectedServedByUser?.id}
                    onChange={(value) => {
                      const servedByUser = servedByUsers.find(
                        (u) => u.id === value,
                      );
                      setSelectedServedByUser(servedByUser || null);
                      form.setFieldsValue({ served_by_id: value });
                    }}
                    style={{ flex: 1 }}
                  >
                    {servedByUsers.map((user) => (
                      <Option key={user.id} value={user.id}>
                        {user.name}
                      </Option>
                    ))}
                  </Select>
                  {/* <Button
                    icon={<PlusOutlined />}
                    onClick={() => setCustomerModalOpen(true)}
                    title="Add new customer"
                  /> */}
                </div>
              </Form.Item>
            </Col>
            <Col span={6}>
              <Form.Item label="Price Type">
                <Button
                  icon={<SwapOutlined />}
                  onClick={() =>
                    setPriceType(
                      priceType === PriceType.REGULAR
                        ? PriceType.WHOLESALE
                        : PriceType.REGULAR,
                    )
                  }
                  type={
                    priceType === PriceType.WHOLESALE ? "primary" : "default"
                  }
                  style={{ width: "100%" }}
                >
                  {priceType === PriceType.WHOLESALE ? "Wholesale" : "Regular"}
                </Button>
              </Form.Item>
            </Col>
          </Row>
        </div>

        <div style={{ borderRadius: 8, marginBottom: 16 }}>
          <h3 style={{ marginBottom: 12 }}>Product Selection</h3>
          <Select
            placeholder="Search and select products..."
            showSearch
            allowClear
            style={{ width: "100%" }}
            optionFilterProp="children"
            value={null}
            onSearch={setProductSearch}
            onClear={() => setProductSearch("")}
            onChange={(value) => {
              if (value) {
                const selectedVariant = filteredVariants.find(
                  (v) => v.id === value,
                );
                if (selectedVariant) {
                  addToSale(selectedVariant);
                }
              }
              setProductSearch("");
            }}
            filterOption={false}
            loading={productsForSaleQuery.isLoading}
            disabled={!selectedBranch}
          >
            {filteredVariants.map((variant) => (
              <Option
                key={variant.id}
                value={variant.id}
                label={getProductVariantSearchLabel(variant)}
              >
                <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                  {variant.image && (
                    <img
                      src={variant.image}
                      alt={variant.name}
                      style={{
                        width: 24,
                        height: 24,
                        objectFit: "cover",
                        borderRadius: 4,
                      }}
                    />
                  )}
                  <div>
                    <span style={{ fontWeight: 500 }}>
                      {variant.product_name} - {variant.name}
                    </span>
                    {variant.product_code && (
                      <div style={{ fontSize: 11, color: "#666" }}>
                        Code: {variant.product_code}
                      </div>
                    )}
                    {variant.sku && (
                      <div style={{ fontSize: 11, color: "#666" }}>
                        SKU: {variant.sku}
                      </div>
                    )}
                    {variant.barcode && (
                      <div style={{ fontSize: 11, color: "#666" }}>
                        Barcode: {variant.barcode}
                      </div>
                    )}
                    {variant.locations?.length ? (
                      <div style={{ fontSize: 11, color: "#666" }}>
                        <EnvironmentOutlined /> {variant.locations.join(", ")}
                      </div>
                    ) : null}
                    {variant.available_quantity !== undefined && (
                      <div style={{ fontSize: 11, color: "#666" }}>
                        Stock: {variant.available_quantity} {variant.unit_name}
                      </div>
                    )}
                    <div style={{ fontSize: 11, color: "#666" }}>
                      <Money
                        value={
                          priceType === PriceType.WHOLESALE
                            ? variant.wholesale_price || variant.regular_price
                            : variant.regular_price
                        }
                      />
                    </div>
                  </div>
                </div>
              </Option>
            ))}
          </Select>
        </div>

        <div style={{ borderRadius: 8, marginBottom: 16 }}>
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              marginBottom: 12,
            }}
          >
            <h3 style={{ margin: 0 }}>Sale Items</h3>
          </div>
          <Table
            columns={saleItemColumns}
            dataSource={selectedItems}
            rowKey={(record) => record.variant_id}
            size="small"
            pagination={false}
            locale={{ emptyText: "No items added yet" }}
          />
        </div>

        <div style={{ borderRadius: 8, marginBottom: 16 }}>
          {effectiveAppliedPromotions.length > 0 ? (
            <div style={{ marginBottom: 12 }}>
              <Space wrap>
                {effectiveAppliedPromotions.map((promotion) => (
                  <Tag
                    key={promotion.id}
                    color="green"
                    closable
                    onClose={(e) => {
                      e.preventDefault();
                      removeAppliedPromotion(promotion.id);
                    }}
                  >
                    Applied: {promotion.name}
                  </Tag>
                ))}
                <Button
                  type="link"
                  size="small"
                  onClick={clearAppliedPromotions}
                >
                  Remove All Promotions
                </Button>
              </Space>
            </div>
          ) : null}
          <Row gutter={16}>
            <Col span={8}>
              <Row gutter={8}>
                <Col span={10}>
                  <Form.Item label="Average Type">
                    <Radio.Group
                      value={averageDiscountType}
                      onChange={(e) => setAverageDiscountType(e.target.value)}
                      size="small"
                    >
                      <Radio value={DiscountType.FLAT}>Fixed</Radio>
                      <Radio value={DiscountType.PERCENTAGE}>Percent</Radio>
                    </Radio.Group>
                  </Form.Item>
                </Col>
                <Col span={7}>
                  <Form.Item
                    label="Avg Discount"
                    name="average_discount_amount"
                  >
                    <InputNumber
                      min={0}
                      style={{ width: "100%" }}
                      size="small"
                      placeholder="0"
                      onPressEnter={(e) => {
                        (e.target as HTMLInputElement).blur();
                      }}
                    />
                  </Form.Item>
                </Col>
                <Col span={7}>
                  <Form.Item label="Shipping" name="shipping_cost">
                    <InputNumber
                      min={0}
                      style={{ width: "100%" }}
                      size="small"
                      placeholder="0"
                      onPressEnter={(e) => {
                        // Just blur the input, the global handler will handle form submission
                        (e.target as HTMLInputElement).blur();
                      }}
                    />
                  </Form.Item>
                </Col>
              </Row>
            </Col>
            <Col span={8}>
              <div style={{ marginBottom: 16 }}>
                <h4 style={{ marginBottom: 12, fontSize: 14 }}>
                  Payment Methods
                </h4>

                <div style={{ marginBottom: 8 }}>
                  <Button
                    type="dashed"
                    size="small"
                    icon={<PlusOutlined />}
                    onClick={() => {
                      const remainingAmount = Math.max(
                        0,
                        totals.total -
                          salePayments.reduce(
                            (sum, p) => sum + (Number(p.amount) || 0),
                            0,
                          ),
                      );
                      const newPayment: SalePayment = {
                        payment_method: PaymentMethod.CASH,
                        amount:
                          remainingAmount > 0 ? remainingAmount : totals.total,
                        reference: "",
                        // notes: "",
                      };
                      setSalePayments([...salePayments, newPayment]);
                    }}
                    style={{ width: "100%" }}
                  >
                    Add Payment Method
                  </Button>
                </div>

                <div style={{ minHeight: "auto" }}>
                  {salePayments.map((payment, index) => {
                    const requiresProvider = paymentMethodRequiresProvider(
                      payment.payment_method,
                    );
                    const providerOptions = getPaymentProviderOptions(
                      payment.payment_method,
                    );

                    return (
                      <div key={index} style={{ marginBottom: 8 }}>
                        <Row gutter={4}>
                          {/* Payment Method */}
                          <Col span={requiresProvider ? 6 : 10}>
                            <Select
                              size="small"
                              value={payment.payment_method}
                              onChange={(value) => {
                                const updatedPayments = [...salePayments];
                                updatedPayments[index] = {
                                  ...updatedPayments[index],
                                  payment_method: value,
                                  payment_type: undefined, // reset subtype on method change
                                };
                                setSalePayments(updatedPayments);
                              }}
                              style={{ width: "100%" }}
                              placeholder="Method"
                              popupMatchSelectWidth={false}
                            >
                              <Option value={PaymentMethod.CASH}>Cash</Option>
                              <Option value={PaymentMethod.CARD}>Card</Option>
                              <Option value={PaymentMethod.CHEQUE}>
                                Cheque
                              </Option>
                              <Option value={PaymentMethod.BANK_TRANSFER}>
                                Bank Transfer
                              </Option>
                              <Option value={PaymentMethod.MOBILE_MONEY}>
                                Mobile Money
                              </Option>
                              <Option value={PaymentMethod.MFS}>MFS</Option>
                              <Option value={PaymentMethod.CREDIT}>
                                Credit
                              </Option>
                              <Option value={PaymentMethod.EXCHANGE}>
                                Exchange
                              </Option>
                            </Select>
                          </Col>

                          {/* Bank or MFS sub-selector */}
                          <Col span={requiresProvider ? 7 : 0}>
                            {requiresProvider ? (
                              <Select
                                size="small"
                                showSearch
                                allowClear
                                placeholder={getPaymentProviderPlaceholder(
                                  payment.payment_method,
                                )}
                                value={payment.payment_type || undefined}
                                onChange={(value) => {
                                  const updatedPayments = [...salePayments];
                                  updatedPayments[index] = {
                                    ...updatedPayments[index],
                                    payment_type: value,
                                  };
                                  setSalePayments(updatedPayments);
                                }}
                                style={{ width: "100%" }}
                                optionFilterProp="label"
                                options={providerOptions}
                                popupMatchSelectWidth={false}
                                listHeight={200}
                              />
                            ) : null}
                          </Col>

                          {/* Amount */}
                          <Col span={requiresProvider ? 4 : 6}>
                            <InputNumber
                              size="small"
                              value={payment.amount}
                              onChange={(value) => {
                                const updatedPayments = [...salePayments];
                                // A cleared box stays empty (KI-065); a blank amount counts as 0 wherever it is summed or sent
                                updatedPayments[index].amount = value as number;
                                setSalePayments(updatedPayments);
                              }}
                              onPressEnter={(e) =>
                                (e.target as HTMLInputElement).blur()
                              }
                              min={0}
                              precision={2}
                              style={{ width: "100%" }}
                              placeholder="0.00"
                            />
                          </Col>

                          {/* Reference */}
                          <Col span={requiresProvider ? 5 : 6}>
                            <Input
                              size="small"
                              value={payment.reference}
                              onChange={(e) => {
                                const updatedPayments = [...salePayments];
                                updatedPayments[index].reference =
                                  e.target.value;
                                setSalePayments(updatedPayments);
                              }}
                              onPressEnter={(e) =>
                                (e.target as HTMLInputElement).blur()
                              }
                              placeholder="Reference"
                            />
                          </Col>

                          {/* Delete */}
                          <Col span={2}>
                            <Button
                              size="small"
                              danger
                              icon={<DeleteOutlined />}
                              onClick={() => {
                                setSalePayments(
                                  salePayments.filter((_, i) => i !== index),
                                );
                              }}
                            />
                          </Col>
                        </Row>
                      </div>
                    );
                  })}
                </div>
              </div>
            </Col>
            <Col span={8}>
              <div
                style={{
                  padding: 12,
                  borderRadius: 6,
                }}
              >
                <div
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    marginBottom: 4,
                  }}
                >
                  <Text style={{ fontSize: 12 }}>Subtotal:</Text>
                  <Text style={{ fontSize: 12 }} strong>
                    <Money value={totals.subtotal} />
                  </Text>
                </div>
                <div
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    marginBottom: 4,
                  }}
                >
                  <Text style={{ fontSize: 12 }}>Tax:</Text>
                  <Text style={{ fontSize: 12 }}>
                    <Money value={totals.totalTax} />
                  </Text>
                </div>
                {totals.promotionDiscount > 0 && (
                  <div
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      marginBottom: 4,
                    }}
                  >
                    <Text style={{ fontSize: 12, color: "#52c41a" }}>
                      Promo Discount:
                    </Text>
                    <Text style={{ fontSize: 12, color: "#52c41a" }}>
                      <Money value={totals.promotionDiscount} negative />
                    </Text>
                  </div>
                )}
                {totals.averageDiscount > 0 && (
                  <div
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      marginBottom: 4,
                    }}
                  >
                    <Text style={{ fontSize: 12 }}>Average Discount:</Text>
                    <Text style={{ fontSize: 12 }}>
                      <Money value={totals.averageDiscount} negative />
                    </Text>
                  </div>
                )}
                {totals.specialDiscount > 0 && (
                  <div
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      marginBottom: 4,
                    }}
                  >
                    <Text style={{ fontSize: 12 }}>Special Discount:</Text>
                    <Text style={{ fontSize: 12 }}>
                      <Money value={totals.specialDiscount} negative />
                    </Text>
                  </div>
                )}
                {/* {totals.promotionDiscount === 0 &&
                  totals.averageDiscount === 0 &&
                  totals.specialDiscount === 0 && (
                      <div
                        style={{
                          display: "flex",
                          justifyContent: "space-between",
                          marginBottom: 4,
                        }}
                      >
                        <Text style={{ fontSize: 12 }}>Discount:</Text>
                        <Text style={{ fontSize: 12 }}>
                          <Money value={totals.finalDiscount} negative />
                        </Text>
                      </div>
                    )} */}
                <div
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    marginBottom: 4,
                  }}
                >
                  <Text style={{ fontSize: 12 }}>Shipping:</Text>
                  <Text style={{ fontSize: 12 }}>
                    <Money value={totals.shippingCost} />
                  </Text>
                </div>
                <Divider style={{ margin: "8px 0" }} />
                <div
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    marginBottom: 4,
                  }}
                >
                  <Text strong>Total:</Text>
                  <Text strong style={{ fontSize: 16 }}>
                    <Money value={totals.total} />
                  </Text>
                </div>
                {dueAmount > 0 && (
                  <div
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      marginBottom: 4,
                    }}
                  >
                    <Text style={{ fontSize: 12 }}>Due:</Text>
                    <Text style={{ fontSize: 12, color: "#ff4d4f" }}>
                      <Money value={dueAmount} />
                    </Text>
                  </div>
                )}
                <div
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    marginBottom: 4,
                  }}
                >
                  <Text style={{ fontSize: 12 }}>Change:</Text>
                  <Text
                    style={{
                      fontSize: 12,
                      color: changeAmount > 0 ? "#52c41a" : undefined,
                    }}
                  >
                    <Money value={changeAmount} />
                  </Text>
                </div>
              </div>
            </Col>
          </Row>
        </div>

        <div style={{ borderRadius: 8 }}>
          <Row gutter={16}>
            <Col span={18}>
              <Form.Item label="Notes" name="notes" style={{ marginBottom: 0 }}>
                <Input.TextArea
                  rows={4}
                  placeholder="Optional notes about this sale"
                />
              </Form.Item>
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 24,
                  marginTop: 12,
                }}
              >
                <Form.Item
                  name="is_online_order"
                  valuePropName="checked"
                  style={{ marginBottom: 0 }}
                >
                  <Checkbox
                    checked={isOnlineOrder}
                    onChange={(e) => onOnlineOrderChange(e.target.checked)}
                  >
                    This is an Online Order
                  </Checkbox>
                </Form.Item>
                {!isOnlineOrder && (
                  <Form.Item
                    name="is_delivery_later"
                    valuePropName="checked"
                    style={{ marginBottom: 0 }}
                  >
                    <Checkbox
                      checked={isDeliveryLater}
                      onChange={(event) =>
                        setIsDeliveryLater(event.target.checked)
                      }
                    >
                      Deliver products later (reserve inventory)
                    </Checkbox>
                  </Form.Item>
                )}
              </div>
            </Col>
            <Col span={6}>
              <div
                style={{
                  display: "flex",
                  flexDirection: "column",
                  justifyContent: "flex-end",
                  height: "100%",
                }}
              >
                <Space direction="vertical" style={{ width: "100%" }}>
                  <Button onClick={() => navigate("/sales")} size="large" block>
                    Cancel
                  </Button>
                  <Button
                    type="primary"
                    htmlType="submit"
                    icon={<CalculatorOutlined />}
                    size="large"
                    disabled={selectedItems.length === 0 || loading}
                    loading={loading}
                    block
                  >
                    Create Sale
                  </Button>
                </Space>
              </div>
            </Col>
          </Row>
        </div>
      </Form>

      <FloatButton
        icon={<TagOutlined />}
        tooltip="Promotions"
        type="primary"
        badge={{ count: (activePromotionsQuery.data || []).length }}
        onClick={() => setPromotionDrawerOpen(true)}
      />
    </div>
  );
};

export default NewSale;
