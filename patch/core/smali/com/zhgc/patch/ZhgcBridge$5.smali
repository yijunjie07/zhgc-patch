.class Lcom/zhgc/patch/ZhgcBridge$5;
.super Ljava/lang/Object;
.source "ZhgcBridge.java"

# interfaces
.implements Ljava/lang/Runnable;


# annotations
.annotation system Ldalvik/annotation/EnclosingMethod;
    value = Lcom/zhgc/patch/ZhgcBridge;->startIme()V
.end annotation

.annotation system Ldalvik/annotation/InnerClass;
    accessFlags = 0x0
    name = null
.end annotation


# instance fields
.field final synthetic this$0:Lcom/zhgc/patch/ZhgcBridge;

.field final synthetic val$w:Landroid/view/Window;


# direct methods
.method constructor <init>(Lcom/zhgc/patch/ZhgcBridge;Landroid/view/Window;)V
    .locals 0
    .annotation system Ldalvik/annotation/MethodParameters;
        accessFlags = {
            0x8010,
            0x1010
        }
        names = {
            null,
            null
        }
    .end annotation

    .annotation system Ldalvik/annotation/Signature;
        value = {
            "()V"
        }
    .end annotation

    .line 149
    iput-object p2, p0, Lcom/zhgc/patch/ZhgcBridge$5;->val$w:Landroid/view/Window;

    iput-object p1, p0, Lcom/zhgc/patch/ZhgcBridge$5;->this$0:Lcom/zhgc/patch/ZhgcBridge;

    invoke-direct {p0}, Ljava/lang/Object;-><init>()V

    return-void
.end method


# virtual methods
.method public run()V
    .locals 3

    .line 152
    iget-object v0, p0, Lcom/zhgc/patch/ZhgcBridge$5;->this$0:Lcom/zhgc/patch/ZhgcBridge;

    invoke-static {v0}, Lcom/zhgc/patch/ZhgcBridge;->access$000(Lcom/zhgc/patch/ZhgcBridge;)Z

    move-result v0

    if-eqz v0, :cond_1

    iget-object v0, p0, Lcom/zhgc/patch/ZhgcBridge$5;->this$0:Lcom/zhgc/patch/ZhgcBridge;

    invoke-static {v0}, Lcom/zhgc/patch/ZhgcBridge;->access$300(Lcom/zhgc/patch/ZhgcBridge;)Ljava/lang/Runnable;

    move-result-object v0

    if-eq v0, p0, :cond_0

    goto :goto_0

    .line 155
    :cond_0
    iget-object v0, p0, Lcom/zhgc/patch/ZhgcBridge$5;->this$0:Lcom/zhgc/patch/ZhgcBridge;

    iget-object v1, p0, Lcom/zhgc/patch/ZhgcBridge$5;->val$w:Landroid/view/Window;

    invoke-static {v0, v1}, Lcom/zhgc/patch/ZhgcBridge;->access$400(Lcom/zhgc/patch/ZhgcBridge;Landroid/view/Window;)V

    .line 156
    iget-object v0, p0, Lcom/zhgc/patch/ZhgcBridge$5;->this$0:Lcom/zhgc/patch/ZhgcBridge;

    invoke-static {v0}, Lcom/zhgc/patch/ZhgcBridge;->access$100(Lcom/zhgc/patch/ZhgcBridge;)Landroid/webkit/WebView;

    move-result-object v0

    const-wide/16 v1, 0x12c

    invoke-virtual {v0, p0, v1, v2}, Landroid/webkit/WebView;->postDelayed(Ljava/lang/Runnable;J)Z

    :cond_1
    :goto_0
    return-void
.end method
