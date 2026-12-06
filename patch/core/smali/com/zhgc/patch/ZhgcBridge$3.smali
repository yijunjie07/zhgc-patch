.class Lcom/zhgc/patch/ZhgcBridge$3;
.super Ljava/lang/Object;
.source "ZhgcBridge.java"

# interfaces
.implements Ljava/lang/Runnable;


# annotations
.annotation system Ldalvik/annotation/EnclosingMethod;
    value = Lcom/zhgc/patch/ZhgcBridge;->haptic(Ljava/lang/String;)V
.end annotation

.annotation system Ldalvik/annotation/InnerClass;
    accessFlags = 0x0
    name = null
.end annotation


# instance fields
.field final synthetic this$0:Lcom/zhgc/patch/ZhgcBridge;

.field final synthetic val$kind:Ljava/lang/String;


# direct methods
.method constructor <init>(Lcom/zhgc/patch/ZhgcBridge;Ljava/lang/String;)V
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

    .line 86
    iput-object p2, p0, Lcom/zhgc/patch/ZhgcBridge$3;->val$kind:Ljava/lang/String;

    iput-object p1, p0, Lcom/zhgc/patch/ZhgcBridge$3;->this$0:Lcom/zhgc/patch/ZhgcBridge;

    invoke-direct {p0}, Ljava/lang/Object;-><init>()V

    return-void
.end method


# virtual methods
.method public run()V
    .locals 3

    .line 90
    :try_start_0
    iget-object v0, p0, Lcom/zhgc/patch/ZhgcBridge$3;->val$kind:Ljava/lang/String;

    if-nez v0, :cond_0

    const-string v0, ""

    .line 92
    :cond_0
    const-string v1, "tick"

    invoke-virtual {v1, v0}, Ljava/lang/String;->equals(Ljava/lang/Object;)Z

    move-result v1

    const/4 v2, 0x1

    if-eqz v1, :cond_1

    const/4 v0, 0x4

    goto :goto_1

    .line 94
    :cond_1
    const-string v1, "long"

    invoke-virtual {v1, v0}, Ljava/lang/String;->equals(Ljava/lang/Object;)Z

    move-result v1

    if-eqz v1, :cond_2

    const/4 v0, 0x0

    goto :goto_1

    .line 96
    :cond_2
    const-string v1, "medium"

    invoke-virtual {v1, v0}, Ljava/lang/String;->equals(Ljava/lang/Object;)Z

    move-result v1

    if-nez v1, :cond_4

    const-string v1, "heavy"

    invoke-virtual {v1, v0}, Ljava/lang/String;->equals(Ljava/lang/Object;)Z

    move-result v0

    if-eqz v0, :cond_3

    goto :goto_0

    :cond_3
    const/4 v0, 0x3

    goto :goto_1

    :cond_4
    :goto_0
    const/4 v0, 0x1

    .line 101
    :goto_1
    iget-object v1, p0, Lcom/zhgc/patch/ZhgcBridge$3;->this$0:Lcom/zhgc/patch/ZhgcBridge;

    invoke-static {v1}, Lcom/zhgc/patch/ZhgcBridge;->access$100(Lcom/zhgc/patch/ZhgcBridge;)Landroid/webkit/WebView;

    move-result-object v1

    invoke-virtual {v1, v0, v2}, Landroid/webkit/WebView;->performHapticFeedback(II)Z
    :try_end_0
    .catchall {:try_start_0 .. :try_end_0} :catchall_0

    :catchall_0
    return-void
.end method
