.class Lcom/zhgc/patch/ZhgcBridge$6;
.super Ljava/lang/Object;
.source "ZhgcBridge.java"

# interfaces
.implements Ljava/lang/Runnable;


# annotations
.annotation system Ldalvik/annotation/EnclosingMethod;
    value = Lcom/zhgc/patch/ZhgcBridge;->keyboard(Z)V
.end annotation

.annotation system Ldalvik/annotation/InnerClass;
    accessFlags = 0x0
    name = null
.end annotation


# instance fields
.field final synthetic this$0:Lcom/zhgc/patch/ZhgcBridge;

.field final synthetic val$show:Z


# direct methods
.method constructor <init>(Lcom/zhgc/patch/ZhgcBridge;Z)V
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

    .line 190
    iput-boolean p2, p0, Lcom/zhgc/patch/ZhgcBridge$6;->val$show:Z

    iput-object p1, p0, Lcom/zhgc/patch/ZhgcBridge$6;->this$0:Lcom/zhgc/patch/ZhgcBridge;

    invoke-direct {p0}, Ljava/lang/Object;-><init>()V

    return-void
.end method


# virtual methods
.method public run()V
    .locals 4

    .line 194
    :try_start_0
    iget-object v0, p0, Lcom/zhgc/patch/ZhgcBridge$6;->this$0:Lcom/zhgc/patch/ZhgcBridge;

    invoke-static {v0}, Lcom/zhgc/patch/ZhgcBridge;->access$100(Lcom/zhgc/patch/ZhgcBridge;)Landroid/webkit/WebView;

    move-result-object v0

    invoke-virtual {v0}, Landroid/webkit/WebView;->getContext()Landroid/content/Context;

    move-result-object v0

    const-string v1, "input_method"

    invoke-virtual {v0, v1}, Landroid/content/Context;->getSystemService(Ljava/lang/String;)Ljava/lang/Object;

    move-result-object v0

    check-cast v0, Landroid/view/inputmethod/InputMethodManager;

    if-nez v0, :cond_0

    goto :goto_0

    .line 198
    :cond_0
    iget-boolean v1, p0, Lcom/zhgc/patch/ZhgcBridge$6;->val$show:Z
    :try_end_0
    .catchall {:try_start_0 .. :try_end_0} :catchall_0

    .line 202
    iget-object v2, p0, Lcom/zhgc/patch/ZhgcBridge$6;->this$0:Lcom/zhgc/patch/ZhgcBridge;

    const/4 v3, 0x0

    if-eqz v1, :cond_1

    .line 199
    :try_start_1
    invoke-static {v2}, Lcom/zhgc/patch/ZhgcBridge;->access$100(Lcom/zhgc/patch/ZhgcBridge;)Landroid/webkit/WebView;

    move-result-object v1

    invoke-virtual {v1}, Landroid/webkit/WebView;->requestFocus()Z

    .line 200
    iget-object v1, p0, Lcom/zhgc/patch/ZhgcBridge$6;->this$0:Lcom/zhgc/patch/ZhgcBridge;

    invoke-static {v1}, Lcom/zhgc/patch/ZhgcBridge;->access$100(Lcom/zhgc/patch/ZhgcBridge;)Landroid/webkit/WebView;

    move-result-object v1

    invoke-virtual {v0, v1, v3}, Landroid/view/inputmethod/InputMethodManager;->showSoftInput(Landroid/view/View;I)Z

    return-void

    .line 202
    :cond_1
    invoke-static {v2}, Lcom/zhgc/patch/ZhgcBridge;->access$100(Lcom/zhgc/patch/ZhgcBridge;)Landroid/webkit/WebView;

    move-result-object v1

    invoke-virtual {v1}, Landroid/webkit/WebView;->getWindowToken()Landroid/os/IBinder;

    move-result-object v1

    invoke-virtual {v0, v1, v3}, Landroid/view/inputmethod/InputMethodManager;->hideSoftInputFromWindow(Landroid/os/IBinder;I)Z
    :try_end_1
    .catchall {:try_start_1 .. :try_end_1} :catchall_0

    :catchall_0
    :goto_0
    return-void
.end method
