package com.zhgc.patch;

import android.app.Activity;
import android.content.Context;
import android.content.ContextWrapper;
import android.view.HapticFeedbackConstants;
import android.view.Window;
import android.view.WindowManager;
import android.view.inputmethod.InputMethodManager;
import android.view.MotionEvent;
import android.view.View;
import android.view.ViewParent;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;

/**
 * 给网页用的一个小接口 window.zhgcNative：系统触感（haptic）、锁住外层滚动（lockScroll）、显示 / 收起键盘（keyboard）。网页的 navigator.vibrate 只能按毫秒震，
 * 太短感觉不到，而且手指刚按下时还常被浏览器拦着；系统触感就是 App 里点按钮那种清脆的「哒」，还会跟着系统设置走
 * （关了触感就不震）。
 *
 * apply.py 在 UtsWebviewComponent 里 App 注册自己的 jsAndroid 接口那一句后面插 ZhgcBridge.attach(webview)，
 * 所以网页一打开就有。接口只能让手机震一下、改窗口的键盘模式、显示 / 收起键盘，别的什么都做不了。
 *
 * keyboard：网页的 navigator.virtualKeyboard.show/hide 和 virtualkeyboardpolicy 在这个 WebView 里不管用（实测），
 * 交作业页要「点工具不动键盘、展开面板收起键盘、收起面板还回来」，显示 / 收起键盘由这里调系统的输入法。
 *
 * lockScroll：App 打开网页的页面最外层是一个能上下滚的容器（weex 的 DCWXScrollView），网页的高度是写死的；
 * 窗口是 adjustResize，键盘一弹出窗口变矮，这个容器就能滚了，手指在网页上一滑就被它抢走（整页带着 App 标题栏一起滚，
 * 网页收不到滑动）。它改写了 dispatchTouchEvent，不理 requestDisallowInterceptTouchEvent，所以锁住时干脆把窗口改成
 * adjustNothing：键盘弹出窗口不变矮，容器装得下就不会滚（网页的 visualViewport 照样会缩到键盘上面，网页按它排版）。
 * 解开（或网页从窗口上拿掉）时改回原来的模式。
 * 改了这个文件要运行 dev/make-smali.sh 重新生成 patch/core/smali/。
 */
public final class ZhgcBridge {
    public static final String NAME = "zhgcNative";
    private final WebView view;
    private volatile boolean lock;
    private int savedMode = -1; // 锁住前窗口的 softInputMode（主线程里用）
    private Runnable imePoll;

    private ZhgcBridge(WebView view) {
        this.view = view;
    }

    public static void attach(WebView view) {
        try {
            if (view != null) {
                final ZhgcBridge b = new ZhgcBridge(view);
                view.addJavascriptInterface(b, NAME);
                // 网页从窗口上拿掉（按返回键关了页面）也要把窗口模式改回去
                view.addOnAttachStateChangeListener(new View.OnAttachStateChangeListener() {
                    @Override
                    public void onViewAttachedToWindow(View v) {
                    }

                    @Override
                    public void onViewDetachedFromWindow(View v) {
                        b.lock = false;
                        b.stopIme();
                    }
                });
                view.setOnTouchListener(new View.OnTouchListener() {
                    @Override
                    public boolean onTouch(View v, MotionEvent e) {
                        if (b.lock) {
                            int a = e.getActionMasked();
                            if (a == MotionEvent.ACTION_DOWN || a == MotionEvent.ACTION_MOVE) {
                                ViewParent p = v.getParent();
                                if (p != null) {
                                    p.requestDisallowInterceptTouchEvent(true);
                                }
                            }
                        }
                        return false; // 网页照常处理
                    }
                });
            }
        } catch (Throwable e) {
            // 不影响 App
        }
    }

    /** 系统触感反馈（tick 最轻、tap 轻点、medium 中等、long 长按），跟着系统触感开关走。 */
    @JavascriptInterface
    public void haptic(final String kind) {
        view.post(new Runnable() {
            @Override
            public void run() {
                try {
                    String k = kind == null ? "" : kind;
                    int code;
                    if ("tick".equals(k)) {
                        code = HapticFeedbackConstants.CLOCK_TICK;
                    } else if ("long".equals(k)) {
                        code = HapticFeedbackConstants.LONG_PRESS;
                    } else if ("medium".equals(k) || "heavy".equals(k)) {
                        code = HapticFeedbackConstants.VIRTUAL_KEY;
                    } else {
                        code = HapticFeedbackConstants.KEYBOARD_TAP;
                    }
                    view.performHapticFeedback(code, HapticFeedbackConstants.FLAG_IGNORE_VIEW_SETTING);
                } catch (Throwable e) {
                    // 不影响 App
                }
            }
        });
    }

    /** 锁住 / 解开外层容器的滚动（交作业页、课表页打开时锁）。 */
    @JavascriptInterface
    public void lockScroll(final boolean on) {
        lock = on;
        view.post(new Runnable() {
            @Override
            public void run() {
                if (on) {
                    startIme();
                } else {
                    stopIme();
                }
            }
        });
    }

    private Activity activity() {
        Context c = view.getContext();
        for (int i = 0; i < 10 && c != null; i++) {
            if (c instanceof Activity) {
                return (Activity) c;
            }
            c = c instanceof ContextWrapper ? ((ContextWrapper) c).getBaseContext() : null;
        }
        return null;
    }

    // 主线程：窗口改成 adjustNothing；App 换页时可能会把模式改回去，锁着的时候每 300ms 看一眼
    private void startIme() {
        try {
            final Activity a = activity();
            if (a == null) {
                return;
            }
            final Window w = a.getWindow();
            if (savedMode < 0) {
                savedMode = w.getAttributes().softInputMode;
            }
            applyNothing(w);
            if (imePoll == null) {
                imePoll = new Runnable() {
                    @Override
                    public void run() {
                        if (!lock || imePoll != this) {
                            return;
                        }
                        applyNothing(w);
                        view.postDelayed(this, 300);
                    }
                };
                view.post(imePoll);
            }
        } catch (Throwable e) {
            // 不影响 App
        }
    }

    private void applyNothing(Window w) {
        int mode = w.getAttributes().softInputMode;
        int want = (mode & ~WindowManager.LayoutParams.SOFT_INPUT_MASK_ADJUST) | WindowManager.LayoutParams.SOFT_INPUT_ADJUST_NOTHING;
        if (mode != want) {
            w.setSoftInputMode(want);
        }
    }

    void stopIme() {
        try {
            imePoll = null;
            Activity a = activity();
            if (a != null && savedMode >= 0) {
                a.getWindow().setSoftInputMode(savedMode);
            }
            savedMode = -1;
        } catch (Throwable e) {
            // 不影响 App
        }
    }

    /** 显示 / 收起键盘（显示时网页里得有拿着焦点的输入框）。 */
    @JavascriptInterface
    public void keyboard(final boolean show) {
        view.post(new Runnable() {
            @Override
            public void run() {
                try {
                    InputMethodManager imm = (InputMethodManager) view.getContext().getSystemService(Context.INPUT_METHOD_SERVICE);
                    if (imm == null) {
                        return;
                    }
                    if (show) {
                        view.requestFocus();
                        imm.showSoftInput(view, 0);
                    } else {
                        imm.hideSoftInputFromWindow(view.getWindowToken(), 0);
                    }
                } catch (Throwable e) {
                    // 不影响 App
                }
            }
        });
    }

    @JavascriptInterface
    public int version() {
        return 3;
    }
}
